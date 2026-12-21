import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Plus,
  RefreshCw,
  Ruler,
} from 'lucide-react';
import {
  GAUGE_STATUS_LABELS_FA,
  GAUGE_TYPE_LABELS_FA,
  type GaugeStatusType,
  type GaugeTypeCode,
  type MeasuringGaugeDto,
} from '../../types/qualityIatf';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface GaugeCalibrationPanelProps {
  actorName: string;
}

function statusTone(status: GaugeStatusType): 'positive' | 'critical' | 'negative' | 'neutral' {
  switch (status) {
    case 'CALIBRATED':
      return 'positive';
    case 'DUE_SOON':
      return 'critical';
    case 'EXPIRED':
    case 'OUT_OF_SERVICE':
      return 'negative';
    default:
      return 'neutral';
  }
}

export const GaugeCalibrationPanel: React.FC<GaugeCalibrationPanelProps> = ({ actorName }) => {
  const [gauges, setGauges] = useState<MeasuringGaugeDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Add gauge dialog
  const [addOpen, setAddOpen] = useState(false);
  const [assetCode, setAssetCode] = useState('');
  const [name, setName] = useState('');
  const [gaugeType, setGaugeType] = useState<GaugeTypeCode>('MICROMETER');
  const [serialNumber, setSerialNumber] = useState('');
  const [location, setLocation] = useState('سالن پرس');
  const [cycleDays, setCycleDays] = useState('180');
  const [lastCalDate, setLastCalDate] = useState(new Date().toISOString().slice(0, 10));

  // Record calibration dialog
  const [calGauge, setCalGauge] = useState<MeasuringGaugeDto | null>(null);
  const [certNo, setCertNo] = useState('');
  const [labName, setLabName] = useState('آزمایشگاه همکار تاییدصلاحیت‌شده');
  const [calDate, setCalDate] = useState(new Date().toISOString().slice(0, 10));
  const [calError, setCalError] = useState('0');
  const [calResult, setCalResult] = useState<'PASS' | 'ADJUSTED_PASS' | 'FAIL'>('PASS');
  const [submitting, setSubmitting] = useState(false);

  const loadGauges = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/quality-iatf/gauges');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در دریافت لیست ابزارها');
      setGauges(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در بارگذاری گیج‌ها' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGauges();
  }, [loadGauges]);

  const counts = useMemo(() => ({
    total: gauges.length,
    calibrated: gauges.filter(g => g.status === 'CALIBRATED').length,
    dueSoon: gauges.filter(g => g.status === 'DUE_SOON').length,
    expired: gauges.filter(g => g.status === 'EXPIRED').length,
    outOfService: gauges.filter(g => g.status === 'OUT_OF_SERVICE').length,
  }), [gauges]);

  const filtered = useMemo(
    () => (statusFilter === 'ALL' ? gauges : gauges.filter(g => g.status === statusFilter)),
    [gauges, statusFilter],
  );

  // Calendar timeline grouping by month (YYYY-MM)
  const calendarGroups = useMemo(() => {
    const map = new Map<string, MeasuringGaugeDto[]>();
    for (const g of gauges) {
      if (!g.nextCalibrationDueAt) continue;
      const ym = g.nextCalibrationDueAt.slice(0, 7);
      const list = map.get(ym) || [];
      list.push(g);
      map.set(ym, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [gauges]);

  const handleCreateGauge = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/quality-iatf/gauges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetCode: assetCode.trim(),
          name: name.trim(),
          gaugeType,
          serialNumber: serialNumber.trim() || null,
          location: location.trim() || null,
          calibrationCycleDays: Number(cycleDays) || 180,
          lastCalibratedAt: lastCalDate || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت ابزار');
      setAddOpen(false);
      setAssetCode('');
      setName('');
      setSerialNumber('');
      await loadGauges();
      setMessage({ tone: 'success', text: `ابزار ${json.data.assetCode} با موفقیت ثبت شد.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت ابزار اندازه‌گیری' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calGauge) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/quality-iatf/gauges/${encodeURIComponent(calGauge.id)}/calibrations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          certificateNumber: certNo.trim(),
          labName: labName.trim(),
          calibratedAt: calDate,
          measurementError: calError !== '' ? Number(calError) : null,
          result: calResult,
          performedBy: actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ثبت گواهی کالیبراسیون ناموفق بود');
      setCalGauge(null);
      setCertNo('');
      await loadGauges();
      setMessage({
        tone: 'success',
        text: `گواهی کالیبراسیون ابزار ${calGauge.assetCode} ثبت و وضعیت به «${GAUGE_STATUS_LABELS_FA[json.data.gauge.status as GaugeStatusType]}» بروزرسانی شد.`,
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت گواهی کالیبراسیون' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleOos = async (g: MeasuringGaugeDto) => {
    setMessage(null);
    try {
      const res = await fetch(`/api/quality-iatf/gauges/${encodeURIComponent(g.id)}/service-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outOfService: g.status !== 'OUT_OF_SERVICE' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در تغییر وضعیت');
      await loadGauges();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در بروزرسانی وضعیت ابزار' });
    }
  };

  return (
    <div dir="rtl" className="space-y-4">
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Ruler className="w-4 h-4 text-[var(--fiori-brand)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                کالیبراسیون ابزارهای اندازه‌گیری و فیکسچرهای کنترلی (MSA)
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                قفل خودکار ثبت بازرسی (IQC/IPQC/FQC/FAI/SPC) هنگام انقضای کالیبراسیون · ارسال هشدار زنده به Exception Center
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setAddOpen(true)} className="sap-btn-emphasized h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              <span>ثبت ابزار جدید</span>
            </button>
            <button type="button" onClick={loadGauges} className="sap-btn-standard h-8 px-2.5 text-xs cursor-pointer" aria-label="بروزرسانی">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 border-b border-[var(--fiori-border-subtle)] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[var(--fiori-border-subtle)]">
          {[
            { id: 'ALL', label: 'کل ابزارها', val: counts.total, cls: 'text-[var(--fiori-text-primary)]' },
            { id: 'CALIBRATED', label: 'کالیبره و معتبر', val: counts.calibrated, cls: 'text-[var(--fiori-positive)]' },
            { id: 'DUE_SOON', label: 'نزدیک سررسید (≤۱۴ روز)', val: counts.dueSoon, cls: 'text-[var(--fiori-critical)]' },
            { id: 'EXPIRED', label: 'منقضی‌شده (قفل)', val: counts.expired, cls: 'text-[var(--fiori-negative)]' },
            { id: 'OUT_OF_SERVICE', label: 'خارج از سرویس', val: counts.outOfService, cls: 'text-[var(--fiori-negative)]' },
          ].map(k => (
            <button
              key={k.id}
              type="button"
              onClick={() => setStatusFilter(k.id)}
              className={`p-3 text-right hover:bg-[var(--fiori-bg-hover)] cursor-pointer transition ${
                statusFilter === k.id ? 'bg-[var(--fiori-brand-bg)]/50' : ''
              }`}
            >
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">{k.label}</div>
              <div className={`text-lg font-mono tabular-nums font-semibold ${k.cls}`}>{formatNumber(k.val)}</div>
            </button>
          ))}
        </div>

        <div className="p-3.5 space-y-4">
          {message && (
            <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
              {message.text}
            </FioriMessageStrip>
          )}

          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--fiori-text-secondary)]">
              ابزار اندازه‌گیری در این فیلتر ثبت نشده است.
            </div>
          ) : (
            <div className="overflow-x-auto border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-subtle)]">
                  <tr>
                    <th className="py-2 px-3 text-right font-semibold">کد اموال / نام ابزار</th>
                    <th className="py-2 px-3 text-right font-semibold">نوع / سریال</th>
                    <th className="py-2 px-3 text-right font-semibold">سررسید کالیبراسیون</th>
                    <th className="py-2 px-3 text-right font-semibold">وضعیت</th>
                    <th className="py-2 px-3 text-left font-semibold">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                  {filtered.map(g => (
                    <tr key={g.id} className="hover:bg-[var(--fiori-bg-hover)]">
                      <td className="py-2 px-3">
                        <div className="font-mono font-semibold text-[var(--fiori-text-primary)]">{g.assetCode}</div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)]">{g.name} · {g.location || '—'}</div>
                      </td>
                      <td className="py-2 px-3 text-[11px] text-[var(--fiori-text-secondary)]">
                        {GAUGE_TYPE_LABELS_FA[g.gaugeType]} · <span className="font-mono">{g.serialNumber || '—'}</span>
                      </td>
                      <td className="py-2 px-3 text-[11px] font-mono tabular-nums text-[var(--fiori-text-primary)]">
                        {g.nextCalibrationDueAt ? g.nextCalibrationDueAt.slice(0, 10) : 'ثبت نشده'}
                        {g.daysUntilDue !== null && (
                          <div className="text-[10px] text-[var(--fiori-text-secondary)] font-sans">
                            {g.daysUntilDue < 0
                              ? `${toPersianDigits(Math.abs(g.daysUntilDue))} روز تاخیر`
                              : `${toPersianDigits(g.daysUntilDue)} روز باقیمانده`}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <FioriObjectStatus tone={statusTone(g.status)} label={GAUGE_STATUS_LABELS_FA[g.status]} />
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setCalGauge(g)}
                            className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>ثبت گواهی</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleOos(g)}
                            className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            {g.status === 'OUT_OF_SERVICE' ? 'بازگشت به سرویس' : 'خارج از سرویس'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Monthly Calibration Calendar */}
          {calendarGroups.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--fiori-text-primary)]">
                <Calendar className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>تقویم سررسید کالیبراسیون ابزارها</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {calendarGroups.map(([ym, items]) => (
                  <div key={ym} className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-semibold border-b border-[var(--fiori-border-subtle)] pb-1">
                      <span className="font-mono">{ym}</span>
                      <span className="text-[11px] text-[var(--fiori-text-secondary)]">{toPersianDigits(items.length)} ابزار</span>
                    </div>
                    {items.map(g => (
                      <div key={g.id} className="flex items-center justify-between text-[11px] gap-2">
                        <span className="truncate">
                          <span className="font-mono font-medium">{g.assetCode}</span> · {g.name}
                        </span>
                        <FioriObjectStatus tone={statusTone(g.status)} label={g.nextCalibrationDueAt?.slice(8, 10) || ''} />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Add Gauge Dialog */}
      <FioriDialog
        isOpen={addOpen}
        onClose={() => setAddOpen(false)}
        title="ثبت ابزار اندازه‌گیری / فیکسچر کنترلی جدید"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setAddOpen(false)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button type="submit" form="add-gauge-form" disabled={submitting} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              ثبت ابزار
            </button>
          </>
        }
      >
        <form id="add-gauge-form" onSubmit={handleCreateGauge} className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">کد اموال *</label>
            <input required value={assetCode} onChange={e => setAssetCode(e.target.value)} placeholder="GAU-MIC-01" className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">نوع ابزار</label>
            <select value={gaugeType} onChange={e => setGaugeType(e.target.value as GaugeTypeCode)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              {Object.entries(GAUGE_TYPE_LABELS_FA).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">نام ابزار *</label>
            <input required value={name} onChange={e => setName(e.target.value)} placeholder="میکرومتر دیجیتال ۰ تا ۲۵ میلی‌متر" className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">شماره سریال</label>
            <input value={serialNumber} onChange={e => setSerialNumber(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">محل استقرار</label>
            <input value={location} onChange={e => setLocation(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">دوره کالیبراسیون (روز)</label>
            <input type="number" min={7} value={cycleDays} onChange={e => setCycleDays(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">تاریخ آخرین کالیبراسیون</label>
            <input type="date" value={lastCalDate} onChange={e => setLastCalDate(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
        </form>
      </FioriDialog>

      {/* Record Calibration Certificate Dialog */}
      <FioriDialog
        isOpen={Boolean(calGauge)}
        onClose={() => setCalGauge(null)}
        title={`ثبت گواهی کالیبراسیون — ${calGauge?.assetCode || ''}`}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setCalGauge(null)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button type="submit" form="record-cal-form" disabled={submitting} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              ثبت گواهی
            </button>
          </>
        }
      >
        <form id="record-cal-form" onSubmit={handleRecordCalibration} className="space-y-3 text-xs">
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">شماره گواهی کالیبراسیون *</label>
            <input required value={certNo} onChange={e => setCertNo(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">نام آزمایشگاه *</label>
            <input required value={labName} onChange={e => setLabName(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">تاریخ کالیبراسیون *</label>
              <input type="date" required value={calDate} onChange={e => setCalDate(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">خطای اندازه‌گیری</label>
              <input type="number" step="0.0001" value={calError} onChange={e => setCalError(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">نتیجه آزمون</label>
            <select value={calResult} onChange={e => setCalResult(e.target.value as any)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              <option value="PASS">تایید (PASS)</option>
              <option value="ADJUSTED_PASS">تایید پس از تنظیم (ADJUSTED_PASS)</option>
              <option value="FAIL">مردود — خروج از سرویس (FAIL)</option>
            </select>
          </div>
        </form>
      </FioriDialog>
    </div>
  );
};
