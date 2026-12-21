import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Plus,
  Save,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CuttingSlittingPlanDto,
  SlittingOptimizationResponse,
  SlittingPatternResult,
} from '../../types/coilSlitting';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface CoilOption {
  id: string;
  coilNumber: string;
  materialGrade?: string;
  thicknessMm?: number;
  widthMm?: number;
}

interface CoilSlittingOptimizerModalProps {
  isOpen: boolean;
  onClose: () => void;
  coils: CoilOption[];
  actorName: string;
  onProgramCreated?: () => void;
}

interface DemandDraft {
  id: string;
  partCode: string;
  partName: string;
  stripWidthMm: string;
  requiredStrips: string;
}

const STRIP_COLORS = [
  'bg-[#0a6ed1]',
  'bg-[#107e3e]',
  'bg-[#e9730c]',
  'bg-[#5899da]',
  'bg-[#2b7d2b]',
  'bg-[#6c4f9b]',
];

export const CoilSlittingOptimizerModal: React.FC<CoilSlittingOptimizerModalProps> = ({
  isOpen,
  onClose,
  coils,
  actorName,
  onProgramCreated,
}) => {
  const [selectedCoilId, setSelectedCoilId] = useState('');
  const [coilCode, setCoilCode] = useState('COIL-1250');
  const [coilWidthMm, setCoilWidthMm] = useState('1250');
  const [coilThicknessMm, setCoilThicknessMm] = useState('0.8');
  const [materialGrade, setMaterialGrade] = useState('ST14');
  const [bladeKerfMm, setBladeKerfMm] = useState('1.5');
  const [edgeTrimPerSideMm, setEdgeTrimPerSideMm] = useState('10');
  const [minUsableOffcutWidthMm, setMinUsableOffcutWidthMm] = useState('50');
  const [demands, setDemands] = useState<DemandDraft[]>([
    { id: 'd1', partCode: 'P-100', partName: 'نوار عرض ۳۰۰', stripWidthMm: '300', requiredStrips: '' },
    { id: 'd2', partCode: 'P-200', partName: 'نوار عرض ۲۰۰', stripWidthMm: '200', requiredStrips: '' },
  ]);

  const [result, setResult] = useState<SlittingOptimizationResponse | null>(null);
  const [savedPlans, setSavedPlans] = useState<CuttingSlittingPlanDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const loadPlans = useCallback(async () => {
    try {
      const res = await fetch('/api/slitting/plans');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success && Array.isArray(json.data)) {
        setSavedPlans(json.data);
      }
    } catch {
      // ignore initial list error
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadPlans();
    }
  }, [isOpen, loadPlans]);

  const handleSelectCoil = (id: string) => {
    setSelectedCoilId(id);
    const coil = coils.find(c => c.id === id);
    if (!coil) return;
    setCoilCode(coil.coilNumber);
    if (coil.widthMm) setCoilWidthMm(String(coil.widthMm));
    if (coil.thicknessMm) setCoilThicknessMm(String(coil.thicknessMm));
    if (coil.materialGrade) setMaterialGrade(coil.materialGrade);
  };

  const handleOptimize = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch('/api/slitting/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coilWidthMm: Number(coilWidthMm),
          bladeKerfMm: Number(bladeKerfMm),
          edgeTrimPerSideMm: Number(edgeTrimPerSideMm),
          minUsableOffcutWidthMm: Number(minUsableOffcutWidthMm),
          maxPatterns: 6,
          demands: demands
            .filter(d => Number(d.stripWidthMm) > 0)
            .map(d => ({
              id: d.id,
              partCode: d.partCode.trim() || d.id,
              partName: d.partName.trim() || d.partCode.trim() || 'نوار',
              stripWidthMm: Number(d.stripWidthMm),
              requiredStrips: d.requiredStrips ? Number(d.requiredStrips) : null,
            })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در محاسبه الگوهای نواربری');
      }
      setResult(json.data);
      if (!json.data?.patterns?.length) {
        setMessage({
          tone: 'warning',
          text: 'هیچ الگوی معتبری برای عرض کلاف و نوارهای واردشده یافت نشد.',
        });
      }
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در بهینه‌سازی نواربری',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSavePattern = async (pattern: SlittingPatternResult) => {
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch('/api/slitting/plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coilId: selectedCoilId || null,
          coilCode: coilCode.trim() || 'COIL',
          coilWidthMm: Number(coilWidthMm),
          coilThicknessMm: Number(coilThicknessMm),
          materialGrade: materialGrade.trim() || 'ST14',
          bladeKerfMm: Number(bladeKerfMm),
          edgeTrimMm: Number(edgeTrimPerSideMm) * 2,
          pattern,
          createdBy: actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'ذخیره الگو ناموفق بود');
      }
      setMessage({
        tone: 'success',
        text: `الگوی نواربری ${json.data.planNumber} با کمترین پرت (${toPersianDigits(json.data.trimWastePercent)}٪) ذخیره شد.`,
      });
      await loadPlans();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ذخیره الگو' });
    } finally {
      setBusy(false);
    }
  };

  const handleConvertPlan = async (plan: CuttingSlittingPlanDto) => {
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/slitting/plans/${encodeURIComponent(plan.id)}/convert-to-program`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actorName }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'تبدیل به برنامه برشکاری ناموفق بود');
      }
      setMessage({
        tone: 'success',
        text: `الگوی ${plan.planNumber} به برنامه برشکاری ${json.data.plan.cuttingProgramNumber} تبدیل شد.`,
      });
      await loadPlans();
      if (onProgramCreated) onProgramCreated();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در تبدیل الگو' });
    } finally {
      setBusy(false);
    }
  };

  const handleCompletePlan = async (plan: CuttingSlittingPlanDto) => {
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/slitting/plans/${encodeURIComponent(plan.id)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minOffcutWidthMm: Number(minUsableOffcutWidthMm),
          actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'تکمیل الگو ناموفق بود');
      }
      const offcutCode = json.data?.plan?.generatedOffcutCode;
      setMessage({
        tone: 'success',
        text: offcutCode
          ? `الگوی ${plan.planNumber} تکمیل شد و نوار مازاد ${offcutCode} به‌صورت خودکار در انبار آفکات ثبت گردید.`
          : `الگوی ${plan.planNumber} تکمیل شد (عرض باقیمانده کمتر از حد نصاب آفکات بود).`,
      });
      await loadPlans();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در تکمیل الگو' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <FioriDialog
      isOpen={isOpen}
      onClose={onClose}
      title="بهینه‌ساز نواربری یک‌بعدی کلاف (1D Coil Slitting Optimizer)"
      subtitle="محاسبه ریاضی الگوهای برش طولی با لحاظ تلرانس تیغه (Kerf) و حاشیه لبه (Trim Scrap) · ثبت خودکار نوار مازاد"
      icon={<Scissors className="w-4 h-4" />}
      tone="brand"
      size="xl"
      footer={
        <button type="button" onClick={onClose} className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer">
          بستن
        </button>
      }
    >
      <div className="space-y-4 text-xs">
        {message && (
          <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
            {message.text}
          </FioriMessageStrip>
        )}

        <form onSubmit={handleOptimize} className="space-y-3 border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-3 bg-[var(--fiori-bg-subtle)]/40">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
            <div className="col-span-2">
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                انتخاب کلاف موجود (اختیاری)
              </label>
              <select
                value={selectedCoilId}
                onChange={e => handleSelectCoil(e.target.value)}
                className="w-full h-8 px-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              >
                <option value="">ورود دستی ابعاد کلاف</option>
                {coils.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.coilNumber} · {c.materialGrade || ''} · {c.widthMm || 0}mm
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">کد کلاف</label>
              <input
                value={coilCode}
                onChange={e => setCoilCode(e.target.value)}
                className="w-full h-8 px-2 font-mono bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">عرض کلاف (mm)</label>
              <input
                type="number"
                step="0.1"
                required
                value={coilWidthMm}
                onChange={e => setCoilWidthMm(e.target.value)}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">ضخامت (mm)</label>
              <input
                type="number"
                step="0.01"
                required
                value={coilThicknessMm}
                onChange={e => setCoilThicknessMm(e.target.value)}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">گرید</label>
              <input
                value={materialGrade}
                onChange={e => setMaterialGrade(e.target.value)}
                className="w-full h-8 px-2 font-mono bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">تلرانس تیغه (mm)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={bladeKerfMm}
                onChange={e => setBladeKerfMm(e.target.value)}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">حاشیه هر لبه (mm)</label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={edgeTrimPerSideMm}
                onChange={e => setEdgeTrimPerSideMm(e.target.value)}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">حداقل عرض آفکات (mm)</label>
              <input
                type="number"
                step="1"
                min="10"
                value={minUsableOffcutWidthMm}
                onChange={e => setMinUsableOffcutWidthMm(e.target.value)}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--fiori-text-primary)]">نوارهای درخواستی</span>
              <button
                type="button"
                onClick={() =>
                  setDemands(prev => [
                    ...prev,
                    {
                      id: `d${Date.now()}`,
                      partCode: `P-${prev.length + 1}`,
                      partName: 'نوار جدید',
                      stripWidthMm: '150',
                      requiredStrips: '',
                    },
                  ])
                }
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>افزودن عرض نوار</span>
              </button>
            </div>
            {demands.map((d, idx) => (
              <div key={d.id} className="grid grid-cols-12 gap-2 items-center">
                <input
                  value={d.partCode}
                  onChange={e =>
                    setDemands(prev => prev.map((r, i) => (i === idx ? { ...r, partCode: e.target.value } : r)))
                  }
                  placeholder="کد قطعه"
                  className="col-span-3 h-8 px-2 font-mono bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
                <input
                  value={d.partName}
                  onChange={e =>
                    setDemands(prev => prev.map((r, i) => (i === idx ? { ...r, partName: e.target.value } : r)))
                  }
                  placeholder="نام قطعه / نوار"
                  className="col-span-4 h-8 px-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
                <input
                  type="number"
                  step="0.1"
                  required
                  value={d.stripWidthMm}
                  onChange={e =>
                    setDemands(prev => prev.map((r, i) => (i === idx ? { ...r, stripWidthMm: e.target.value } : r)))
                  }
                  placeholder="عرض (mm)"
                  className="col-span-2 h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
                <input
                  type="number"
                  min="1"
                  value={d.requiredStrips}
                  onChange={e =>
                    setDemands(prev => prev.map((r, i) => (i === idx ? { ...r, requiredStrips: e.target.value } : r)))
                  }
                  placeholder="حداکثر تعداد"
                  className="col-span-2 h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
                <div className="col-span-1 flex justify-end">
                  {demands.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setDemands(prev => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={busy}
              className="sap-btn-emphasized h-8 px-4 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{busy ? 'در حال محاسبه...' : 'محاسبه بهترین الگوهای برش'}</span>
            </button>
          </div>
        </form>

        {result && result.patterns.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
              <span>
                عرض مفید قابل برش: <strong className="font-mono tabular-nums text-[var(--fiori-text-primary)]">{formatNumber(result.usableWidthMm)} mm</strong> · حاشیه لبه دو طرف: {formatNumber(result.totalEdgeTrimMm)} mm · تیغه: {formatNumber(result.bladeKerfMm)} mm
              </span>
            </div>
            {result.patterns.map(pat => (
              <div
                key={`${pat.rank}-${pat.patternLabel}`}
                className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2 bg-[var(--fiori-bg-surface)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <FioriObjectStatus
                      tone={pat.rank === 1 ? 'positive' : 'info'}
                      label={`رتبه ${toPersianDigits(pat.rank)}`}
                    />
                    <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                      {pat.patternLabel}
                    </span>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                      پرت کل: <strong>{toPersianDigits(pat.trimWastePercent)}٪</strong> · بهره‌وری: {toPersianDigits(pat.utilizationPercent)}٪ · باقیمانده: {formatNumber(pat.remnantWidthMm)} mm
                    </span>
                    {pat.canSaveOffcut && (
                      <FioriObjectStatus tone="positive" label="قابل ثبت به‌عنوان نوار مازاد" />
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSavePattern(pat)}
                    className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3 h-3" />
                    <span>ذخیره الگو</span>
                  </button>
                </div>

                {/* Proportional horizontal slitting bar */}
                <div className="w-full h-7 flex rounded-[var(--fiori-radius-xs)] overflow-hidden border border-[var(--fiori-border-subtle)] bg-[#eef1f4]" dir="ltr">
                  {result.edgeTrimPerSideMm > 0 && (
                    <div
                      title={`حاشیه لبه: ${result.edgeTrimPerSideMm} mm`}
                      className="h-full bg-[#9aa5b1] shrink-0"
                      style={{ width: `${(result.edgeTrimPerSideMm / result.coilWidthMm) * 100}%` }}
                    />
                  )}
                  {pat.cuts.flatMap((cut, ci) =>
                    Array.from({ length: cut.count }).map((_, k) => (
                      <div
                        key={`${ci}-${k}`}
                        title={`${cut.partCode}: ${cut.stripWidthMm} mm`}
                        className={`h-full ${STRIP_COLORS[ci % STRIP_COLORS.length]} text-white text-[10px] font-mono flex items-center justify-center border-r border-white/70 truncate px-0.5`}
                        style={{ width: `${(cut.stripWidthMm / result.coilWidthMm) * 100}%` }}
                      >
                        {cut.stripWidthMm}
                      </div>
                    )),
                  )}
                  {pat.remnantWidthMm > 0 && (
                    <div
                      title={`باقیمانده: ${pat.remnantWidthMm} mm`}
                      className={`h-full flex items-center justify-center text-[10px] font-mono truncate px-1 ${
                        pat.canSaveOffcut ? 'bg-[#d4f0dc] text-[#107e3e]' : 'bg-[#ffd6d6] text-[#bb0000]'
                      }`}
                      style={{ width: `${(pat.remnantWidthMm / result.coilWidthMm) * 100}%` }}
                    >
                      {pat.remnantWidthMm}
                    </div>
                  )}
                  {result.edgeTrimPerSideMm > 0 && (
                    <div
                      title={`حاشیه لبه: ${result.edgeTrimPerSideMm} mm`}
                      className="h-full bg-[#9aa5b1] shrink-0"
                      style={{ width: `${(result.edgeTrimPerSideMm / result.coilWidthMm) * 100}%` }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {savedPlans.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
            <h4 className="font-semibold text-[var(--fiori-text-primary)]">
              الگوهای ذخیره‌شده ({toPersianDigits(savedPlans.length)})
            </h4>
            <div className="space-y-1.5">
              {savedPlans.slice(0, 8).map(plan => (
                <div
                  key={plan.id}
                  className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                        {plan.planNumber}
                      </span>
                      <FioriObjectStatus
                        tone={
                          plan.status === 'COMPLETED'
                            ? 'positive'
                            : plan.status === 'CONVERTED'
                              ? 'brand'
                              : 'neutral'
                        }
                        label={
                          plan.status === 'COMPLETED'
                            ? 'تکمیل‌شده'
                            : plan.status === 'CONVERTED'
                              ? `برنامه ${plan.cuttingProgramNumber || ''}`
                              : 'پیشنهادی'
                        }
                      />
                      <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                        کلاف {plan.coilCode} · پرت {toPersianDigits(plan.trimWastePercent)}٪ · باقیمانده {formatNumber(plan.remnantWidthMm)} mm
                      </span>
                    </div>
                    {plan.generatedOffcutCode && (
                      <div className="text-[11px] text-[var(--fiori-positive)]">
                        نوار مازاد ایجادشده: <span className="font-mono">{plan.generatedOffcutCode}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {plan.status === 'PROPOSED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleConvertPlan(plan)}
                        className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <ArrowRight className="w-3 h-3" />
                        <span>تبدیل به برنامه برش</span>
                      </button>
                    )}
                    {plan.status !== 'COMPLETED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleCompletePlan(plan)}
                        className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3 text-[var(--fiori-positive)]" />
                        <span>اتمام و ثبت آفکات</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </FioriDialog>
  );
};
