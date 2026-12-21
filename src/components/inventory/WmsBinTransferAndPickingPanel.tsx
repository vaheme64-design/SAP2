import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Boxes,
  RefreshCw,
  Search,
  Sparkles,
  Warehouse,
} from 'lucide-react';
import type { PhysicalCoil } from '../../types/inventory';
import {
  type BinTransferResultDto,
  type PickingSuggestionsResponseDto,
  type WarehouseBinUtilizationDto,
} from '../../types/wmsOperations';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import { FioriIconTabBar, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface WmsBinTransferAndPickingPanelProps {
  coils: PhysicalCoil[];
  actorName: string;
  onTransferComplete?: () => Promise<void>;
}

type WmsTab = 'PICKING' | 'BIN_TRANSFER' | 'BINS';

export const WmsBinTransferAndPickingPanel: React.FC<WmsBinTransferAndPickingPanelProps> = ({
  coils,
  actorName,
  onTransferComplete,
}) => {
  const [activeTab, setActiveTab] = useState<WmsTab>('PICKING');
  const [bins, setBins] = useState<WarehouseBinUtilizationDto[]>([]);
  const [loadingBins, setLoadingBins] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Bin-to-bin transfer form
  const [warehouseFilterId, setWarehouseFilterId] = useState<string>('');
  const [sourceLocationId, setSourceLocationId] = useState<string>('');
  const [targetLocationId, setTargetLocationId] = useState<string>('');
  const [selectedCoilId, setSelectedCoilId] = useState<string>('');
  const [partId, setPartId] = useState<string>('');
  const [quantity, setQuantity] = useState<string>('');
  const [weightKg, setWeightKg] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submittingTransfer, setSubmittingTransfer] = useState(false);
  const [lastTransfer, setLastTransfer] = useState<BinTransferResultDto | null>(null);

  // FIFO / Offcut picking form
  const [pickGrade, setPickGrade] = useState<string>('');
  const [pickThickness, setPickThickness] = useState<string>('');
  const [pickWidth, setPickWidth] = useState<string>('');
  const [pickWeight, setPickWeight] = useState<string>('1000');
  const [pickWarehouseId, setPickWarehouseId] = useState<string>('');
  const [pickingLoading, setPickingLoading] = useState(false);
  const [pickingResult, setPickingResult] = useState<PickingSuggestionsResponseDto | null>(null);

  const loadBins = useCallback(async () => {
    setLoadingBins(true);
    try {
      const res = await fetch('/api/wms/bins');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت لیست لوکیشن‌های انبار');
      }
      setBins(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در دریافت اطلاعات لوکیشن‌ها',
      });
    } finally {
      setLoadingBins(false);
    }
  }, []);

  useEffect(() => {
    loadBins();
  }, [loadBins]);

  const warehouses = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string }>();
    for (const b of bins) {
      if (!map.has(b.warehouseId)) {
        map.set(b.warehouseId, {
          id: b.warehouseId,
          code: b.warehouseCode,
          name: b.warehouseName || b.warehouseCode,
        });
      }
    }
    return Array.from(map.values());
  }, [bins]);

  const filteredBins = useMemo(() => {
    if (!warehouseFilterId) return bins;
    return bins.filter(b => b.warehouseId === warehouseFilterId);
  }, [bins, warehouseFilterId]);

  const sourceBin = useMemo(
    () => bins.find(b => b.id === sourceLocationId) || null,
    [bins, sourceLocationId],
  );

  const targetBinOptions = useMemo(() => {
    if (!sourceBin) return filteredBins;
    return bins.filter(b => b.warehouseId === sourceBin.warehouseId && b.id !== sourceBin.id);
  }, [bins, filteredBins, sourceBin]);

  const handleSelectCoil = (coilId: string) => {
    setSelectedCoilId(coilId);
    const coil = coils.find(c => c.id === coilId);
    if (!coil) return;
    if (coil.partId) setPartId(coil.partId);
    if (coil.warehouseId) setWarehouseFilterId(coil.warehouseId);
    const rem = Number(coil.remainingWeightKg || 0);
    if (rem > 0) {
      setQuantity(String(rem));
      setWeightKg(String(rem));
    }
    const matchingBin = bins.find(
      b =>
        b.warehouseId === coil.warehouseId &&
        coil.warehouseLocationCode &&
        b.code === coil.warehouseLocationCode,
    );
    if (matchingBin) setSourceLocationId(matchingBin.id);
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!sourceLocationId || !targetLocationId) {
      setMessage({ tone: 'warning', text: 'انتخاب لوکیشن مبدأ و مقصد الزامی است.' });
      return;
    }
    if (!partId.trim()) {
      setMessage({ tone: 'warning', text: 'شناسه کالا / قطعه را انتخاب یا وارد کنید.' });
      return;
    }
    const qtyNum = Number(quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setMessage({ tone: 'warning', text: 'مقدار جابجایی باید عددی بزرگ‌تر از صفر باشد.' });
      return;
    }

    setSubmittingTransfer(true);
    try {
      const idempotencyKey = `BIN-${sourceLocationId}-${targetLocationId}-${partId}-${Date.now()}`;
      const res = await fetch('/api/wms/bin-transfer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          sourceLocationId,
          targetLocationId,
          partId: partId.trim(),
          quantity: qtyNum,
          weightKg: weightKg ? Number(weightKg) : undefined,
          physicalCoilId: selectedCoilId || null,
          actorName,
          notes: notes.trim() || undefined,
          idempotencyKey,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'ثبت جابجایی داخلی ناموفق بود.');
      }
      setLastTransfer(json.data);
      setMessage({
        tone: 'success',
        text: `سند جابجایی داخلی ${json.data.documentNumber} از ${json.data.sourceLocationCode} به ${json.data.targetLocationCode} با موفقیت ثبت شد.`,
      });
      setNotes('');
      await loadBins();
      if (onTransferComplete) await onTransferComplete();
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در اجرای جابجایی داخلی',
      });
    } finally {
      setSubmittingTransfer(false);
    }
  };

  const handleSuggestPicking = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const reqWt = Number(pickWeight);
    if (!Number.isFinite(reqWt) || reqWt <= 0) {
      setMessage({ tone: 'warning', text: 'وزن مورد نیاز باید بزرگ‌تر از صفر باشد.' });
      return;
    }
    setPickingLoading(true);
    try {
      const res = await fetch('/api/wms/picking-suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          materialGrade: pickGrade.trim() || undefined,
          thicknessMm: pickThickness ? Number(pickThickness) : undefined,
          requiredWidthMm: pickWidth ? Number(pickWidth) : undefined,
          requiredWeightKg: reqWt,
          warehouseId: pickWarehouseId || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در محاسبه پیشنهاد برداشت');
      }
      setPickingResult(json.data);
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در محاسبه پیشنهاد هوشمند برداشت',
      });
    } finally {
      setPickingLoading(false);
    }
  };

  const partOptions = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string }>();
    for (const c of coils) {
      if (c.partId && !map.has(c.partId)) {
        map.set(c.partId, {
          id: c.partId,
          code: c.partCode || c.partId,
          name: c.partName || c.materialGrade || '',
        });
      }
    }
    return Array.from(map.values());
  }, [coils]);

  const gradeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of coils) {
      if (c.materialGrade) set.add(c.materialGrade);
    }
    return Array.from(set).sort();
  }, [coils]);

  return (
    <div
      dir="rtl"
      className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden"
    >
      <div className="px-4 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Warehouse className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
          <div>
            <h3 className="text-xs sm:text-sm font-semibold text-[var(--fiori-text-primary)]">
              عملیات فیزیکی انبار (Bin-to-Bin و پیشنهاد هوشمند برداشت Offcut / FIFO)
            </h3>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              اولویت برداشت: نوار مازاد منطبق ← سرکلاف باز (قدیمی‌ترین) ← کلاف کامل (FIFO) · کنترل ظرفیت وزنی لوکیشن مقصد
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadBins}
          disabled={loadingBins}
          className="sap-btn-standard px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingBins ? 'animate-spin' : ''}`} />
          <span>بروزرسانی لوکیشن‌ها</span>
        </button>
      </div>

      <div className="px-3 pt-2 border-b border-[var(--fiori-border-subtle)]">
        <FioriIconTabBar
          activeTab={activeTab}
          onChange={id => setActiveTab(id as WmsTab)}
          tabs={[
            { id: 'PICKING', label: 'پیشنهاد برداشت (Offcut + FIFO)' },
            { id: 'BIN_TRANSFER', label: 'جابجایی داخلی (Bin-to-Bin)' },
            { id: 'BINS', label: 'ظرفیت لوکیشن‌ها', count: bins.length },
          ]}
        />
      </div>

      <div className="p-4 space-y-3">
        {message && (
          <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
            {message.text}
          </FioriMessageStrip>
        )}

        {activeTab === 'PICKING' && (
          <div className="space-y-4">
            <form
              onSubmit={handleSuggestPicking}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end"
            >
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  گرید ورق / متریال
                </label>
                <input
                  list="wms-grade-list"
                  value={pickGrade}
                  onChange={e => setPickGrade(e.target.value)}
                  placeholder="مثلاً ST14"
                  className="w-full h-8 px-2.5 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-primary)]"
                />
                <datalist id="wms-grade-list">
                  {gradeOptions.map(g => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  ضخامت (mm)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={pickThickness}
                  onChange={e => setPickThickness(e.target.value)}
                  placeholder="مثلاً 0.8"
                  className="w-full h-8 px-2.5 text-xs font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  حداقل عرض (mm)
                </label>
                <input
                  type="number"
                  step="1"
                  value={pickWidth}
                  onChange={e => setPickWidth(e.target.value)}
                  placeholder="اختیاری"
                  className="w-full h-8 px-2.5 text-xs font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  وزن مورد نیاز (kg) *
                </label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={pickWeight}
                  onChange={e => setPickWeight(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  انبار
                </label>
                <select
                  value={pickWarehouseId}
                  onChange={e => setPickWarehouseId(e.target.value)}
                  className="w-full h-8 px-2 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                >
                  <option value="">همه انبارها</option>
                  {warehouses.map(w => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={pickingLoading}
                className="sap-btn-emphasized h-8 px-3 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{pickingLoading ? 'در حال بررسی...' : 'پیشنهاد منبع برداشت'}</span>
              </button>
            </form>

            {pickingResult && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-subtle)] pb-2">
                  <span>
                    نیاز: <strong className="font-mono tabular-nums text-[var(--fiori-text-primary)]">{formatWeightKg(pickingResult.requestedWeightKg)}</strong>
                  </span>
                  <span>·</span>
                  <span>
                    پوشش پیشنهادی:{' '}
                    <strong className="font-mono tabular-nums text-[var(--fiori-positive)]">
                      {formatWeightKg(pickingResult.coveredWeightKg)}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    کسری:{' '}
                    <strong
                      className={`font-mono tabular-nums ${
                        pickingResult.shortageWeightKg > 0 ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-primary)]'
                      }`}
                    >
                      {formatWeightKg(pickingResult.shortageWeightKg)}
                    </strong>
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {toPersianDigits(pickingResult.offcutCount)} نوار مازاد ·{' '}
                    {toPersianDigits(pickingResult.partialCoilCount)} سرکلاف باز ·{' '}
                    {toPersianDigits(pickingResult.fullCoilCount)} کلاف کامل
                  </span>
                </div>

                {pickingResult.suggestions.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                    هیچ نوار مازاد یا کلاف سالمی با مشخصات واردشده یافت نشد.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
                    <table className="w-full text-xs">
                      <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-subtle)]">
                        <tr>
                          <th className="py-2 px-3 text-right font-semibold">اولویت برداشت</th>
                          <th className="py-2 px-3 text-right font-semibold">کد منبع</th>
                          <th className="py-2 px-3 text-right font-semibold">گرید / ابعاد</th>
                          <th className="py-2 px-3 text-right font-semibold">موقعیت</th>
                          <th className="py-2 px-3 text-left font-semibold">موجودی (kg)</th>
                          <th className="py-2 px-3 text-left font-semibold">پیشنهاد برداشت (kg)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                        {pickingResult.suggestions.map(item => (
                          <tr
                            key={`${item.sourceType}-${item.sourceId}`}
                            className="hover:bg-[var(--fiori-bg-hover)]"
                          >
                            <td className="py-2 px-3 whitespace-nowrap">
                              <FioriObjectStatus
                                tone={
                                  item.priorityRank === 1
                                    ? 'positive'
                                    : item.priorityRank === 2
                                      ? 'critical'
                                      : 'info'
                                }
                                label={item.priorityLabelFa}
                              />
                            </td>
                            <td className="py-2 px-3 font-mono text-[var(--fiori-text-primary)] whitespace-nowrap">
                              {item.code}
                            </td>
                            <td className="py-2 px-3 text-[var(--fiori-text-secondary)] tabular-nums">
                              {item.materialGrade || '—'} · {toPersianDigits(item.thicknessMm)}mm × {toPersianDigits(item.widthMm)}mm
                            </td>
                            <td className="py-2 px-3 text-[var(--fiori-text-secondary)]">
                              {item.warehouseCode}
                              {item.locationCode ? ` · ${item.locationCode}` : ''}
                            </td>
                            <td className="py-2 px-3 text-left font-mono tabular-nums text-[var(--fiori-text-primary)]">
                              {formatNumber(item.availableWeightKg)}
                            </td>
                            <td className="py-2 px-3 text-left font-mono tabular-nums font-semibold text-[var(--fiori-brand)]">
                              {item.recommendedPickKg > 0 ? formatNumber(item.recommendedPickKg) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'BIN_TRANSFER' && (
          <form onSubmit={handleSubmitTransfer} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  انتخاب سریع کلاف فیزیکی (اختیاری)
                </label>
                <select
                  value={selectedCoilId}
                  onChange={e => handleSelectCoil(e.target.value)}
                  className="w-full h-8 px-2 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                >
                  <option value="">— بدون انتخاب کلاف —</option>
                  {coils
                    .filter(c => Number(c.remainingWeightKg || 0) > 0)
                    .map(c => (
                      <option key={c.id} value={c.id}>
                        {c.coilPackNumber || c.coilId} · {c.materialGrade || ''} ({formatNumber(c.remainingWeightKg)} kg)
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  انبار
                </label>
                <select
                  value={warehouseFilterId}
                  onChange={e => {
                    setWarehouseFilterId(e.target.value);
                    setSourceLocationId('');
                    setTargetLocationId('');
                  }}
                  className="w-full h-8 px-2 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                >
                  <option value="">همه انبارها</option>
                  {warehouses.map(w => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  کالا / قطعه *
                </label>
                <input
                  list="wms-part-list"
                  required
                  value={partId}
                  onChange={e => setPartId(e.target.value)}
                  placeholder="شناسه قطعه (partId)"
                  className="w-full h-8 px-2.5 text-xs font-mono bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
                <datalist id="wms-part-list">
                  {partOptions.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  لوکیشن مبدأ *
                </label>
                <select
                  required
                  value={sourceLocationId}
                  onChange={e => {
                    setSourceLocationId(e.target.value);
                    setTargetLocationId('');
                  }}
                  className="w-full h-8 px-2 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                >
                  <option value="">انتخاب لوکیشن مبدأ...</option>
                  {filteredBins.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.warehouseCode} · {b.code} ({formatNumber(b.currentWeightKg)} kg)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  لوکیشن مقصد (هم‌انبار) *
                </label>
                <select
                  required
                  value={targetLocationId}
                  onChange={e => setTargetLocationId(e.target.value)}
                  className="w-full h-8 px-2 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                >
                  <option value="">انتخاب لوکیشن مقصد...</option>
                  {targetBinOptions.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.code} · {b.availableCapacityKg != null ? `ظرفیت آزاد ${formatNumber(b.availableCapacityKg)} kg` : 'بدون محدودیت'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                    مقدار *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={quantity}
                    onChange={e => setQuantity(e.target.value)}
                    className="w-full h-8 px-2.5 text-xs font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                    وزن (kg)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={weightKg}
                    onChange={e => setWeightKg(e.target.value)}
                    placeholder="خودکار"
                    className="w-full h-8 px-2.5 text-xs font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="توضیحات یا شماره برگ انتقال داخلی..."
                className="flex-1 min-w-[220px] h-8 px-2.5 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
              <button
                type="submit"
                disabled={submittingTransfer}
                className="sap-btn-emphasized h-8 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>{submittingTransfer ? 'در حال ثبت...' : 'ثبت سند جابجایی داخلی'}</span>
              </button>
            </div>

            {lastTransfer && (
              <div className="text-[11px] text-[var(--fiori-text-secondary)] pt-1">
                آخرین سند: <span className="font-mono text-[var(--fiori-text-primary)]">{lastTransfer.documentNumber}</span> ·{' '}
                {lastTransfer.sourceLocationCode} ← {lastTransfer.targetLocationCode} ·{' '}
                <span className="tabular-nums">{formatWeightKg(lastTransfer.weightKg)}</span>
              </div>
            )}
          </form>
        )}

        {activeTab === 'BINS' && (
          <div className="space-y-2.5">
            {bins.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                هنوز هیچ لوکیشن فعالی (WarehouseLocation) در انبارها تعریف نشده است.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {bins.map(bin => {
                  const pct = bin.utilizationPercent ?? 0;
                  const barTone =
                    bin.maxCapacityKg == null
                      ? 'bg-[var(--fiori-brand)]'
                      : pct >= 95
                        ? 'bg-[var(--fiori-negative)]'
                        : pct >= 80
                          ? 'bg-[var(--fiori-critical)]'
                          : 'bg-[var(--fiori-positive)]';
                  return (
                    <div
                      key={bin.id}
                      className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-3 space-y-1.5 bg-[var(--fiori-bg-surface)]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Boxes className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                          <span className="font-mono text-xs font-semibold text-[var(--fiori-text-primary)]">
                            {bin.code}
                          </span>
                        </div>
                        <span className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
                          {bin.warehouseName || bin.warehouseCode}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                        <span>موجودی: {formatWeightKg(bin.currentWeightKg)}</span>
                        <span>
                          {bin.maxCapacityKg != null
                            ? `ظرفیت: ${formatWeightKg(bin.maxCapacityKg)} (${toPersianDigits(pct)}٪)`
                            : 'ظرفیت آزاد نامحدود'}
                        </span>
                      </div>
                      {bin.maxCapacityKg != null && (
                        <div className="w-full h-1.5 bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all ${barTone}`}
                            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
