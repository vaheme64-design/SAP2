import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Part } from '../../types/inventory';
import type {
  MeasuringGaugeDto,
  SpcAnalysisResponseDto,
  SpcCharacteristicDto,
} from '../../types/qualityIatf';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface QualitySpcPanelProps {
  parts: Part[];
  actorName: string;
}

const CAPABILITY_BADGE: Record<
  SpcAnalysisResponseDto['capabilityStatus'],
  { label: string; tone: 'positive' | 'critical' | 'negative' | 'neutral' }
> = {
  CAPABLE: { label: 'توانمند (Cpk ≥ 1.33)', tone: 'positive' },
  MARGINAL: { label: 'مرزی (1.00 ≤ Cpk < 1.33)', tone: 'critical' },
  NOT_CAPABLE: { label: 'ناتوان (Cpk < 1.00)', tone: 'negative' },
  INSUFFICIENT_DATA: { label: 'داده ناکافی (نیاز به حداقل ۲ زیرگروه)', tone: 'neutral' },
};

export const QualitySpcPanel: React.FC<QualitySpcPanelProps> = ({ parts, actorName }) => {
  const [characteristics, setCharacteristics] = useState<SpcCharacteristicDto[]>([]);
  const [gauges, setGauges] = useState<MeasuringGaugeDto[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [analysis, setAnalysis] = useState<SpcAnalysisResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Create Characteristic dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [charCode, setCharCode] = useState('');
  const [charName, setCharName] = useState('');
  const [charPartId, setCharPartId] = useState(parts[0]?.id || '');
  const [charStation, setCharStation] = useState('خط پرس ۱');
  const [charUnit, setCharUnit] = useState('mm');
  const [charNominal, setCharNominal] = useState('10');
  const [charUsl, setCharUsl] = useState('10.2');
  const [charLsl, setCharLsl] = useState('9.8');
  const [charSubgroupSize, setCharSubgroupSize] = useState('5');
  const [charCritical, setCharCritical] = useState(true);

  // Record Sample dialog
  const [sampleOpen, setSampleOpen] = useState(false);
  const [sampleValues, setSampleValues] = useState<string[]>(['', '', '', '', '']);
  const [sampleGaugeId, setSampleGaugeId] = useState('');
  const [sampleShift, setSampleShift] = useState('MORNING');
  const [sampleMo, setSampleMo] = useState('');
  const [sampleOperator, setSampleOperator] = useState(actorName || 'اپراتور پای پرس');
  const [submitting, setSubmitting] = useState(false);

  const loadMeta = useCallback(async () => {
    setLoading(true);
    try {
      const [charRes, gaugeRes] = await Promise.all([
        fetch('/api/quality-iatf/spc/characteristics').then(r => r.json()),
        fetch('/api/quality-iatf/gauges').then(r => r.json()),
      ]);
      if (charRes?.success && Array.isArray(charRes.data)) {
        setCharacteristics(charRes.data);
        if (!selectedId && charRes.data.length > 0) {
          setSelectedId(charRes.data[0].id);
        }
      }
      if (gaugeRes?.success && Array.isArray(gaugeRes.data)) {
        setGauges(gaugeRes.data);
      }
    } catch {
      setMessage({ tone: 'error', text: 'خطا در دریافت لیست پارامترهای SPC' });
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadAnalysis = useCallback(async (id: string) => {
    if (!id) {
      setAnalysis(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/quality-iatf/spc/characteristics/${encodeURIComponent(id)}/analysis`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در محاسبه SPC');
      setAnalysis(json.data);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در دریافت تحلیل آماری' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (selectedId) loadAnalysis(selectedId);
  }, [selectedId, loadAnalysis]);

  const handleCreateCharacteristic = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/quality-iatf/spc/characteristics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: charCode.trim(),
          name: charName.trim(),
          partId: charPartId,
          stationName: charStation.trim(),
          unit: charUnit.trim() || 'mm',
          nominal: Number(charNominal),
          usl: Number(charUsl),
          lsl: Number(charLsl),
          subgroupSize: Number(charSubgroupSize),
          isCritical: charCritical,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ثبت پارامتر ناموفق بود.');
      setCreateOpen(false);
      setCharCode('');
      setCharName('');
      await loadMeta();
      setSelectedId(json.data.id);
      setMessage({ tone: 'success', text: `پارامتر کنترلی ${json.data.code} ثبت شد.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ایجاد پارامتر SPC' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenSample = () => {
    const ch = characteristics.find(c => c.id === selectedId);
    const n = ch?.subgroupSize || 5;
    setSampleValues(Array.from({ length: n }, () => ''));
    setSampleOpen(true);
  };

  const handleRecordSample = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const numericValues = sampleValues.map(v => Number(v));
      if (numericValues.some(v => !Number.isFinite(v))) {
        throw new Error('تمام مقادیر زیرگروه باید عدد معتبر باشند.');
      }
      const res = await fetch('/api/quality-iatf/spc/samples', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characteristicId: selectedId,
          values: numericValues,
          gaugeId: sampleGaugeId || null,
          shiftCode: sampleShift,
          moNumber: sampleMo.trim() || null,
          operatorName: sampleOperator.trim() || actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ثبت نمونه SPC ناموفق بود.');
      setAnalysis(json.data);
      setSampleOpen(false);
      setSampleMo('');
      await loadMeta();
      setMessage({ tone: 'success', text: 'نمونه‌برداری زیرگروه ثبت و نمودارهای X̄-R و شاخص‌های Cp/Cpk بروزرسانی شد.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت نمونه‌برداری SPC' });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedGauge = gauges.find(g => g.id === sampleGaugeId) || null;
  const activeChar = analysis?.characteristic || characteristics.find(c => c.id === selectedId) || null;

  return (
    <div dir="rtl" className="space-y-4">
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Activity className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                کنترل آماری فرآیند (SPC — نمودارهای واقعی X̄-R و Cp / Cpk)
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                محاسبه استاندارد AIAG بر اساس ضرایب A2, D3, D4, d2 و قوانین وسترن الکتریک بدون داده ساختگی
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedId}
              onChange={e => setSelectedId(e.target.value)}
              className="h-8 px-2.5 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] min-w-[220px]"
            >
              <option value="">انتخاب پارامتر کنترلی...</option>
              {characteristics.map(c => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name} ({c.partCode})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleOpenSample}
              disabled={!selectedId}
              className="sap-btn-emphasized h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ثبت زیرگروه پای پرس</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!charPartId && parts.length > 0) setCharPartId(parts[0].id);
                setCreateOpen(true);
              }}
              className="sap-btn-standard h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>تعریف پارامتر جدید</span>
            </button>
            <button
              type="button"
              onClick={() => {
                loadMeta();
                if (selectedId) loadAnalysis(selectedId);
              }}
              className="sap-btn-standard h-8 px-2.5 text-xs cursor-pointer"
              aria-label="بروزرسانی SPC"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {message && (
          <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
            {message.text}
          </FioriMessageStrip>
        )}

        {!activeChar ? (
          <div className="py-10 text-center text-xs text-[var(--fiori-text-secondary)]">
            هنوز پارامتر کنترلی SPC انتخاب یا تعریف نشده است. روی «تعریف پارامتر جدید» کلیک کنید.
          </div>
        ) : (
          <div className="space-y-4">
            {/* Spec summary & Cp/Cpk KPI strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[var(--fiori-border-subtle)]">
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">محدوده مجاز (LSL / Nominal / USL)</div>
                <div className="text-xs font-mono tabular-nums font-semibold text-[var(--fiori-text-primary)] mt-0.5">
                  {activeChar.lsl} / {activeChar.nominal} / {activeChar.usl} {activeChar.unit}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">زیرگروه‌ها (n={activeChar.subgroupSize})</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[var(--fiori-text-primary)]">
                  {formatNumber(analysis?.subgroupCount ?? 0)}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">X̿ (میانگین کل)</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[var(--fiori-text-primary)]">
                  {analysis?.xDoubleBar ?? '—'}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">R̄ (میانگین دامنه)</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[var(--fiori-text-primary)]">
                  {analysis?.rBar ?? '—'}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">Cp</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[var(--fiori-brand)]">
                  {analysis?.cp ?? '—'}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">Cpk</div>
                <div
                  className={`text-base font-mono tabular-nums font-semibold ${
                    analysis?.cpk == null
                      ? 'text-[var(--fiori-text-primary)]'
                      : analysis.cpk >= 1.33
                        ? 'text-[var(--fiori-positive)]'
                        : analysis.cpk >= 1.0
                          ? 'text-[var(--fiori-critical)]'
                          : 'text-[var(--fiori-negative)]'
                  }`}
                >
                  {analysis?.cpk ?? '—'}
                </div>
              </div>
              <div className="p-2.5 flex flex-col justify-center gap-1">
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">ارزیابی قابلیت</span>
                {analysis && (
                  <FioriObjectStatus
                    tone={CAPABILITY_BADGE[analysis.capabilityStatus].tone}
                    label={CAPABILITY_BADGE[analysis.capabilityStatus].label}
                  />
                )}
              </div>
            </div>

            {analysis?.insufficientData && (
              <FioriMessageStrip tone="info" compact>
                {analysis.message}
              </FioriMessageStrip>
            )}

            {analysis && !analysis.insufficientData && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* X-bar Chart */}
                <div className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--fiori-text-primary)]">نمودار میانگین (X̄ Chart)</span>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--fiori-text-secondary)]">
                      UCL: {analysis.uclX} · CL: {analysis.xDoubleBar} · LCL: {analysis.lclX}
                    </span>
                  </div>
                  <div className="h-[260px] w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={analysis.points} margin={{ top: 10, right: 16, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e9ee" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        {analysis.uclX !== null && (
                          <ReferenceLine y={analysis.uclX} stroke="#bb0000" strokeDasharray="4 4" label={{ value: 'UCL', fontSize: 10, fill: '#bb0000' }} />
                        )}
                        {analysis.xDoubleBar !== null && (
                          <ReferenceLine y={analysis.xDoubleBar} stroke="#107e3e" label={{ value: 'CL', fontSize: 10, fill: '#107e3e' }} />
                        )}
                        {analysis.lclX !== null && (
                          <ReferenceLine y={analysis.lclX} stroke="#bb0000" strokeDasharray="4 4" label={{ value: 'LCL', fontSize: 10, fill: '#bb0000' }} />
                        )}
                        <ReferenceLine y={activeChar.usl} stroke="#e9730c" strokeDasharray="2 2" label={{ value: 'USL', fontSize: 10, fill: '#e9730c' }} />
                        <ReferenceLine y={activeChar.lsl} stroke="#e9730c" strokeDasharray="2 2" label={{ value: 'LSL', fontSize: 10, fill: '#e9730c' }} />
                        <Line
                          type="monotone"
                          dataKey="mean"
                          name="میانگین زیرگروه"
                          stroke="#0a6ed1"
                          strokeWidth={2}
                          dot={(props: any) => {
                            const { cx, cy, payload } = props;
                            return (
                              <circle
                                key={`x-${payload.sampleId}`}
                                cx={cx}
                                cy={cy}
                                r={payload.outOfControlX ? 5.5 : 3.5}
                                fill={payload.outOfControlX ? '#bb0000' : '#0a6ed1'}
                                stroke="#fff"
                                strokeWidth={1}
                              />
                            );
                          }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* R Chart */}
                <div className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--fiori-text-primary)]">نمودار دامنه تغییرات (R Chart)</span>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--fiori-text-secondary)]">
                      UCL: {analysis.uclR} · CL: {analysis.rBar} · LCL: {analysis.lclR}
                    </span>
                  </div>
                  <div className="h-[260px] w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={analysis.points} margin={{ top: 10, right: 16, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e9ee" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis domain={[0, 'auto']} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        {analysis.uclR !== null && (
                          <ReferenceLine y={analysis.uclR} stroke="#bb0000" strokeDasharray="4 4" label={{ value: 'UCL', fontSize: 10, fill: '#bb0000' }} />
                        )}
                        {analysis.rBar !== null && (
                          <ReferenceLine y={analysis.rBar} stroke="#107e3e" label={{ value: 'R̄', fontSize: 10, fill: '#107e3e' }} />
                        )}
                        {analysis.lclR !== null && analysis.lclR > 0 && (
                          <ReferenceLine y={analysis.lclR} stroke="#bb0000" strokeDasharray="4 4" label={{ value: 'LCL', fontSize: 10, fill: '#bb0000' }} />
                        )}
                        <Line
                          type="monotone"
                          dataKey="range"
                          name="دامنه زیرگروه"
                          stroke="#5899da"
                          strokeWidth={2}
                          dot={(props: any) => {
                            const { cx, cy, payload } = props;
                            return (
                              <circle
                                key={`r-${payload.sampleId}`}
                                cx={cx}
                                cy={cy}
                                r={payload.outOfControlR ? 5.5 : 3.5}
                                fill={payload.outOfControlR ? '#bb0000' : '#0a6ed1'}
                                stroke="#fff"
                                strokeWidth={1}
                              />
                            );
                          }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}

            {/* Western Electric Violations */}
            {analysis && analysis.violations.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--fiori-negative)]">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>هشدارهای خروج از کنترل (Western Electric Rules — {toPersianDigits(analysis.violations.length)} مورد)</span>
                </div>
                <div className="space-y-1">
                  {analysis.violations.slice(0, 10).map((v, i) => (
                    <FioriMessageStrip
                      key={`${v.sampleId}-${v.ruleCode}-${i}`}
                      tone={v.severity === 'CRITICAL' ? 'error' : 'warning'}
                      compact
                    >
                      {v.messageFa}
                    </FioriMessageStrip>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Characteristic Dialog */}
      <FioriDialog
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="تعریف پارامتر کنترلی SPC جدید"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button type="submit" form="spc-create-char-form" disabled={submitting} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              {submitting ? 'در حال ذخیره...' : 'ذخیره پارامتر'}
            </button>
          </>
        }
      >
        <form id="spc-create-char-form" onSubmit={handleCreateCharacteristic} className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">کد پارامتر *</label>
            <input required value={charCode} onChange={e => setCharCode(e.target.value)} placeholder="SPC-DIM-01" className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">نام پارامتر *</label>
            <input required value={charName} onChange={e => setCharName(e.target.value)} placeholder="قطر سوراخ براکت" className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">قطعه *</label>
            <select required value={charPartId} onChange={e => setCharPartId(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              {parts.map(p => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">ایستگاه / پرس *</label>
            <input required value={charStation} onChange={e => setCharStation(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">واحد / اندازه زیرگروه (n)</label>
            <div className="grid grid-cols-2 gap-1.5">
              <input value={charUnit} onChange={e => setCharUnit(e.target.value)} className="h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
              <input type="number" min={2} max={10} value={charSubgroupSize} onChange={e => setCharSubgroupSize(e.target.value)} className="h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">LSL (حد پایین)</label>
            <input type="number" step="0.001" required value={charLsl} onChange={e => setCharLsl(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">Nominal (اسمی) / USL (حد بالا)</label>
            <div className="grid grid-cols-2 gap-1.5">
              <input type="number" step="0.001" required value={charNominal} onChange={e => setCharNominal(e.target.value)} className="h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
              <input type="number" step="0.001" required value={charUsl} onChange={e => setCharUsl(e.target.value)} className="h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
          </div>
          <label className="col-span-2 flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={charCritical} onChange={e => setCharCritical(e.target.checked)} />
            <span>ویژگی بحرانی / خاص ایمنی (CC / SC)</span>
          </label>
        </form>
      </FioriDialog>

      {/* Record Sample Dialog */}
      <FioriDialog
        isOpen={sampleOpen}
        onClose={() => setSampleOpen(false)}
        title={`ثبت نمونه‌برداری پای پرس — ${activeChar?.code || ''}`}
        subtitle={`اندازه زیرگروه: ${toPersianDigits(sampleValues.length)} عدد · ابزار اندازه‌گیری منقضی‌شده توسط سرور قفل می‌شود`}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setSampleOpen(false)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="submit"
              form="spc-record-sample-form"
              disabled={submitting || selectedGauge?.status === 'EXPIRED' || selectedGauge?.status === 'OUT_OF_SERVICE'}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت زیرگروه و محاسبه X̄-R'}
            </button>
          </>
        }
      >
        <form id="spc-record-sample-form" onSubmit={handleRecordSample} className="space-y-3 text-xs">
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">ابزار اندازه‌گیری / گیج (MSA)</label>
            <select
              value={sampleGaugeId}
              onChange={e => setSampleGaugeId(e.target.value)}
              className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            >
              <option value="">— انتخاب گیج (اختیاری) —</option>
              {gauges.map(g => (
                <option key={g.id} value={g.id}>
                  {g.assetCode} — {g.name} ({g.status === 'EXPIRED' ? 'منقضی ⛔' : g.status === 'OUT_OF_SERVICE' ? 'خارج از سرویس ⛔' : 'معتبر ✓'})
                </option>
              ))}
            </select>
            {(selectedGauge?.status === 'EXPIRED' || selectedGauge?.status === 'OUT_OF_SERVICE') && (
              <FioriMessageStrip tone="error" compact className="mt-1.5">
                کالیبراسیون این ابزار منقضی یا خارج از سرویس است و مطابق IATF 16949 اجازه ثبت اندازه‌گیری ندارد.
              </FioriMessageStrip>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">شیفت</label>
              <select value={sampleShift} onChange={e => setSampleShift(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
                <option value="MORNING">صبح</option>
                <option value="AFTERNOON">عصر</option>
                <option value="NIGHT">شب</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">شماره MO</label>
              <input value={sampleMo} onChange={e => setSampleMo(e.target.value)} placeholder="MO-..." className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">اپراتور / بازرس *</label>
              <input required value={sampleOperator} onChange={e => setSampleOperator(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">
              مقادیر اندازه‌گیری‌شده ({activeChar?.unit || 'mm'}) *
            </label>
            <div className="grid grid-cols-5 gap-2">
              {sampleValues.map((val, idx) => (
                <input
                  key={idx}
                  type="number"
                  step="0.0001"
                  required
                  value={val}
                  onChange={e => setSampleValues(prev => prev.map((x, i) => (i === idx ? e.target.value : x)))}
                  placeholder={`x${idx + 1}`}
                  className="h-9 px-2 text-center font-mono tabular-nums border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                />
              ))}
            </div>
          </div>
        </form>
      </FioriDialog>
    </div>
  );
};
