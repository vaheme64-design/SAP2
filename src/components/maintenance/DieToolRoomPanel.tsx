import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { Machine } from '../../types/inventory';
import {
  DIE_LIFECYCLE_STATUS_LABELS,
  type DieLifecycleStatus,
  type DieToolRoomItemDto,
  type DieToolRoomOverviewDto,
} from '../../types/dieToolRoom';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import {
  FioriDialog,
  FioriMessageStrip,
  FioriObjectStatus,
  type FioriStatusTone,
} from '../fiori/ui';

interface DieToolRoomPanelProps {
  machines: Machine[];
  onRefreshGlobalData?: () => Promise<void>;
}

interface MeasurementDraft {
  dimensionLabel: string;
  nominalMm: string;
  toleranceMm: string;
  measuredMm: string;
}

function getStatusTone(status: DieLifecycleStatus): FioriStatusTone {
  switch (status) {
    case 'READY':
      return 'positive';
    case 'ON_MACHINE':
      return 'brand';
    case 'SERVICE_DUE':
    case 'CALIBRATION':
      return 'critical';
    case 'MAINTENANCE':
    case 'RETIRED':
      return 'negative';
    default:
      return 'neutral';
  }
}

export const DieToolRoomPanel: React.FC<DieToolRoomPanelProps> = ({
  machines,
  onRefreshGlobalData,
}) => {
  const [overview, setOverview] = useState<DieToolRoomOverviewDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Dialog targets
  const [mountDie, setMountDie] = useState<DieToolRoomItemDto | null>(null);
  const [mountMachineId, setMountMachineId] = useState('');
  const [mountInstaller, setMountInstaller] = useState('نصاب قالب');
  const [mountAdapterPlate, setMountAdapterPlate] = useState(false);
  const [mountNotes, setMountNotes] = useState('');

  const [unmountDie, setUnmountDie] = useState<DieToolRoomItemDto | null>(null);
  const [unmountBy, setUnmountBy] = useState('اپراتور خط');
  const [unmountEndStrokes, setUnmountEndStrokes] = useState('');
  const [unmountNotes, setUnmountNotes] = useState('');

  const [serviceDie, setServiceDie] = useState<DieToolRoomItemDto | null>(null);
  const [serviceType, setServiceType] = useState<'SHARPENING' | 'OVERHAUL' | 'CLEANING' | 'INSPECTION'>('SHARPENING');
  const [serviceTech, setServiceTech] = useState('تکنسین قالب‌ساز');
  const [serviceNotes, setServiceNotes] = useState('');

  const [inspectDie, setInspectDie] = useState<DieToolRoomItemDto | null>(null);
  const [inspectorName, setInspectorName] = useState('بازرس کنترل کیفیت');
  const [inspectNotes, setInspectNotes] = useState('');
  const [measurements, setMeasurements] = useState<MeasurementDraft[]>([
    { dimensionLabel: 'عرض برش نمونه', nominalMm: '120', toleranceMm: '0.1', measuredMm: '120' },
  ]);

  const [submitting, setSubmitting] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/die-toolroom/overview');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت اطلاعات کارگاه قالب‌سازی');
      }
      setOverview(json.data);
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در بارگذاری وضعیت قالب‌ها',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleScanAlerts = async () => {
    setMessage(null);
    try {
      const res = await fetch('/api/die-toolroom/check-service-alerts', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در پایش آستانه تیزکاری');
      const count = Number(json.data?.triggeredCount || 0);
      setMessage({
        tone: count > 0 ? 'warning' : 'success',
        text:
          count > 0
            ? `${toPersianDigits(count)} قالب به حد نصاب تیزکاری رسید و سفارش کار نت برای آن‌ها صادر شد.`
            : 'همه قالب‌های آماده در بازه مجاز ضرب قرار دارند.',
      });
      await loadOverview();
      if (onRefreshGlobalData) await onRefreshGlobalData();
    } catch (err) {
      setMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در پایش قالب‌ها',
      });
    }
  };

  const handleMountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mountDie || !mountMachineId) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/die-toolroom/mount', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dieId: mountDie.id,
          machineId: mountMachineId,
          installerName: mountInstaller.trim(),
          adapterPlateUsed: mountAdapterPlate,
          notes: mountNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'نصب قالب مجاز نیست.');
      }
      setMessage({
        tone: 'success',
        text: `قالب ${mountDie.code} با ثبت لاگ ${json.data.mountNumber} روی پرس نصب شد.`,
      });
      setMountDie(null);
      setMountNotes('');
      await loadOverview();
      if (onRefreshGlobalData) await onRefreshGlobalData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در نصب قالب' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnmountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unmountDie?.activeMount) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/die-toolroom/mounts/${encodeURIComponent(unmountDie.activeMount.id)}/unmount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unmountedByName: unmountBy.trim(),
          strokesAtUnmount: Number(unmountEndStrokes),
          notes: unmountNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در بازکردن قالب');
      const triggered = Boolean(json.data?.serviceDueTriggered);
      setMessage({
        tone: triggered ? 'warning' : 'success',
        text: triggered
          ? `قالب ${unmountDie.code} باز شد و به دلیل رسیدن به آستانه تیزکاری، در وضعیت «نیازمند تیزکاری» قرار گرفت (سفارش نت: ${json.data.maintenanceRequestNumber || '—'}).`
          : `قالب ${unmountDie.code} با موفقیت از پرس باز شد و آماده نصب مجدد است.`,
      });
      setUnmountDie(null);
      setUnmountNotes('');
      await loadOverview();
      if (onRefreshGlobalData) await onRefreshGlobalData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در بازکردن قالب' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleServiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serviceDie) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/die-toolroom/services', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dieId: serviceDie.id,
          maintenanceRequestId: serviceDie.openMaintenanceRequestId,
          serviceType,
          performedBy: serviceTech.trim(),
          notes: serviceNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت سرویس');
      setMessage({
        tone: 'info',
        text: `سرویس قالب ${serviceDie.code} ثبت شد. قالب اکنون در وضعیت «منتظر بازبینی ابعادی پس از سرویس» است و تا تأیید QC اجازه نصب ندارد.`,
      });
      setServiceDie(null);
      setServiceNotes('');
      await loadOverview();
      if (onRefreshGlobalData) await onRefreshGlobalData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت سرویس' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleInspectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectDie) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/die-toolroom/post-service-inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dieId: inspectDie.id,
          serviceLogId: inspectDie.latestServiceLog?.id,
          inspectorName: inspectorName.trim(),
          notes: inspectNotes.trim() || undefined,
          measurements: measurements.map(m => ({
            dimensionLabel: m.dimensionLabel.trim(),
            nominalMm: Number(m.nominalMm),
            toleranceMm: Number(m.toleranceMm),
            measuredMm: Number(m.measuredMm),
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت بازبینی ابعادی');
      const passed = Boolean(json.data?.passed);
      setMessage({
        tone: passed ? 'success' : 'error',
        text: passed
          ? `بازبینی ابعادی قالب ${inspectDie.code} تأیید شد و قالب مجدداً به وضعیت «آماده نصب روی پرس» برگشت.`
          : `برخی اندازه‌گیری‌های قالب ${inspectDie.code} خارج از تلرانس بود؛ قالب جهت اصلاح مجدد در وضعیت «در کارگاه قالب‌سازی» باقی ماند.`,
      });
      setInspectDie(null);
      setInspectNotes('');
      await loadOverview();
      if (onRefreshGlobalData) await onRefreshGlobalData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت بازبینی' });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedCompat = mountDie?.compatibleMachines.find(c => c.machineId === mountMachineId) || null;
  const summary = overview?.summary;

  return (
    <div dir="rtl" className="space-y-4">
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
              مدیریت چرخه عمر و نصب قالب‌ها (Die Tool Room)
            </h3>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              قفل سازگاری پرس و تناژ (MachineDieCompatibility) · هشدار تیزکاری خودکار · بازبینی ابعادی اجباری پس از سرویس
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleScanAlerts}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--fiori-critical)]" />
              <span>پایش آستانه تیزکاری</span>
            </button>
            <button
              type="button"
              onClick={loadOverview}
              disabled={loading}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
          </div>
        </div>

        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[var(--fiori-border-subtle)] border-b border-[var(--fiori-border-subtle)]">
            {[
              { label: 'کل قالب‌ها', value: summary.totalDies, cls: 'text-[var(--fiori-text-primary)]' },
              { label: 'آماده نصب', value: summary.readyCount, cls: 'text-[var(--fiori-positive)]' },
              { label: 'نصب روی پرس', value: summary.onMachineCount, cls: 'text-[var(--fiori-brand)]' },
              { label: 'نیازمند تیزکاری', value: summary.serviceDueCount, cls: 'text-[var(--fiori-critical)]' },
              { label: 'در قالب‌سازی', value: summary.inMaintenanceCount, cls: 'text-[var(--fiori-negative)]' },
              { label: 'منتظر تایید QC', value: summary.awaitingInspectionCount, cls: 'text-[var(--fiori-critical)]' },
            ].map(k => (
              <div key={k.label} className="px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">{k.label}</div>
                <div className={`text-lg font-semibold font-mono tabular-nums ${k.cls}`}>
                  {formatNumber(k.value)}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="p-3.5 space-y-3">
          {message && (
            <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
              {message.text}
            </FioriMessageStrip>
          )}

          {!overview || overview.dies.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--fiori-text-secondary)]">
              {loading ? 'در حال بارگذاری لیست قالب‌ها...' : 'قالبی در پایگاه‌داده ثبت نشده است.'}
            </div>
          ) : (
            <div className="overflow-x-auto border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-subtle)]">
                  <tr>
                    <th className="py-2 px-3 text-right font-semibold">قالب</th>
                    <th className="py-2 px-3 text-right font-semibold">وضعیت</th>
                    <th className="py-2 px-3 text-right font-semibold">ضرب از آخرین سرویس</th>
                    <th className="py-2 px-3 text-right font-semibold">پرس فعال / تناژ</th>
                    <th className="py-2 px-3 text-left font-semibold">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                  {overview.dies.map(die => (
                    <tr key={die.id} className="hover:bg-[var(--fiori-bg-hover)]">
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                          {die.code}
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                          {die.name} · {die.partCode}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <FioriObjectStatus
                          tone={getStatusTone(die.status)}
                          label={DIE_LIFECYCLE_STATUS_LABELS[die.status] || die.status}
                        />
                      </td>
                      <td className="py-2.5 px-3 min-w-[200px]">
                        <div className="flex justify-between text-[11px] tabular-nums mb-1">
                          <span>
                            {formatNumber(die.strokesSinceService)} / {formatNumber(die.strokesBetweenSharpening)}
                          </span>
                          <span className={die.serviceDue ? 'text-[var(--fiori-negative)] font-semibold' : 'text-[var(--fiori-text-secondary)]'}>
                            {toPersianDigits(die.sharpeningUsagePercent)}٪
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              die.sharpeningUsagePercent >= 100
                                ? 'bg-[var(--fiori-negative)]'
                                : die.sharpeningUsagePercent >= 80
                                  ? 'bg-[var(--fiori-critical)]'
                                  : 'bg-[var(--fiori-positive)]'
                            }`}
                            style={{ width: `${Math.min(100, die.sharpeningUsagePercent)}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-[var(--fiori-text-secondary)]">
                        {die.activeMount ? (
                          <span className="text-[var(--fiori-brand)] font-medium">
                            {die.activeMount.machineCode} · {die.activeMount.installerName}
                          </span>
                        ) : (
                          <span className="tabular-nums">
                            {formatNumber(die.tonnageRequired)} تن · {toPersianDigits(die.compatibleMachines.length)} پرس مجاز
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {die.status === 'READY' && (
                            <button
                              type="button"
                              onClick={() => {
                                setMountDie(die);
                                setMountMachineId(die.compatibleMachines[0]?.machineId || machines[0]?.id || '');
                                setMountAdapterPlate(Boolean(die.compatibleMachines[0]?.adapterPlateRequired));
                              }}
                              className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ArrowDownToLine className="w-3 h-3" />
                              <span>نصب روی پرس</span>
                            </button>
                          )}
                          {die.activeMount && (
                            <button
                              type="button"
                              onClick={() => {
                                setUnmountDie(die);
                                setUnmountEndStrokes(String(die.currentStrokes));
                              }}
                              className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ArrowUpFromLine className="w-3 h-3" />
                              <span>بازکردن قالب</span>
                            </button>
                          )}
                          {die.status !== 'ON_MACHINE' && die.status !== 'RETIRED' && (
                            <button
                              type="button"
                              onClick={() => setServiceDie(die)}
                              className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Wrench className="w-3 h-3" />
                              <span>ثبت تیزکاری</span>
                            </button>
                          )}
                          {(die.status === 'CALIBRATION' || die.status === 'MAINTENANCE') && (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectDie(die);
                                setMeasurements([
                                  { dimensionLabel: 'عرض برش نمونه', nominalMm: '120', toleranceMm: '0.1', measuredMm: '120' },
                                ]);
                              }}
                              className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ClipboardCheck className="w-3 h-3" />
                              <span>بازبینی ابعادی</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {overview && overview.recentMounts.length > 0 && (
            <div className="pt-2 space-y-1.5">
              <h4 className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                آخرین سوابق نصب و بازکردن قالب‌ها
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {overview.recentMounts.slice(0, 6).map(m => (
                  <div
                    key={m.id}
                    className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] px-3 py-2 text-[11px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">{m.dieCode}</span>
                      <span className="text-[var(--fiori-text-secondary)]"> روی {m.machineCode} · {m.installerName}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span className="text-[var(--fiori-text-secondary)]">
                        {formatNumber(m.strokesProduced)} ضرب
                      </span>
                      <FioriObjectStatus
                        tone={m.status === 'MOUNTED' ? 'brand' : 'neutral'}
                        label={m.status === 'MOUNTED' ? 'نصب‌شده' : 'بازشده'}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Mount Dialog */}
      <FioriDialog
        isOpen={Boolean(mountDie)}
        onClose={() => setMountDie(null)}
        title={`نصب قالب ${mountDie?.code || ''} روی پرس`}
        subtitle="بررسی خودکار ماتریس سازگاری (MachineDieCompatibility) و تناژ پرس"
        tone="brand"
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setMountDie(null)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="submit"
              form="die-mount-form"
              disabled={submitting || !mountMachineId}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'در حال ثبت...' : 'تأیید و ثبت نصب قالب'}
            </button>
          </>
        }
      >
        <form id="die-mount-form" onSubmit={handleMountSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">
              پرس مقصد *
            </label>
            <select
              required
              value={mountMachineId}
              onChange={e => {
                setMountMachineId(e.target.value);
                const c = mountDie?.compatibleMachines.find(x => x.machineId === e.target.value);
                setMountAdapterPlate(Boolean(c?.adapterPlateRequired));
              }}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            >
              <option value="">انتخاب پرس...</option>
              {machines.map(m => {
                const isCompat = mountDie?.compatibleMachines.some(c => c.machineId === m.id);
                return (
                  <option key={m.id} value={m.id}>
                    {m.code} — {m.name} {isCompat ? '(سازگار ✓)' : '(عدم ثبت سازگاری)'}
                  </option>
                );
              })}
            </select>
          </div>
          {mountMachineId && !selectedCompat && (
            <FioriMessageStrip tone="error" compact>
              این پرس در ماتریس سازگاری (MachineDieCompatibility) برای این قالب تعریف نشده است و سرور اجازه نصب را نمی‌دهد.
            </FioriMessageStrip>
          )}
          {selectedCompat && !selectedCompat.tonnageSufficient && (
            <FioriMessageStrip tone="error" compact>
              تناژ این پرس ({formatNumber(selectedCompat.tonnageCapacity || 0)} تن) از تناژ مورد نیاز قالب ({formatNumber(mountDie?.tonnageRequired || 0)} تن) کمتر است.
            </FioriMessageStrip>
          )}
          {selectedCompat && selectedCompat.tonnageSufficient && (
            <FioriMessageStrip tone="success" compact>
              سازگاری تایید شد
              {selectedCompat.adapterPlateRequired
                ? ` · نیازمند صفحه واسط (${selectedCompat.adapterPlateCode || 'استاندارد'})`
                : ' · بدون نیاز به صفحه واسط'}
            </FioriMessageStrip>
          )}
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">
              نام نصاب قالب *
            </label>
            <input
              required
              value={mountInstaller}
              onChange={e => setMountInstaller(e.target.value)}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={mountAdapterPlate}
              onChange={e => setMountAdapterPlate(e.target.checked)}
            />
            <span>صفحه واسط (Adapter Plate) نصب شده است</span>
          </label>
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">توضیحات</label>
            <textarea
              rows={2}
              value={mountNotes}
              onChange={e => setMountNotes(e.target.value)}
              className="w-full p-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
        </form>
      </FioriDialog>

      {/* Unmount Dialog */}
      <FioriDialog
        isOpen={Boolean(unmountDie)}
        onClose={() => setUnmountDie(null)}
        title={`بازکردن قالب ${unmountDie?.code || ''} از پرس`}
        subtitle={`ضرب ابتدای نصب: ${formatNumber(unmountDie?.activeMount?.strokesAtMount || 0)}`}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setUnmountDie(null)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="submit"
              form="die-unmount-form"
              disabled={submitting}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت بازکردن قالب'}
            </button>
          </>
        }
      >
        <form id="die-unmount-form" onSubmit={handleUnmountSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">نام بازکننده قالب *</label>
            <input
              required
              value={unmountBy}
              onChange={e => setUnmountBy(e.target.value)}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">شمارشگر ضرب انتهای نصب *</label>
            <input
              type="number"
              required
              min={unmountDie?.activeMount?.strokesAtMount || 0}
              value={unmountEndStrokes}
              onChange={e => setUnmountEndStrokes(e.target.value)}
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">توضیحات</label>
            <textarea
              rows={2}
              value={unmountNotes}
              onChange={e => setUnmountNotes(e.target.value)}
              className="w-full p-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
        </form>
      </FioriDialog>

      {/* Sharpening Service Dialog */}
      <FioriDialog
        isOpen={Boolean(serviceDie)}
        onClose={() => setServiceDie(null)}
        title={`ثبت سرویس و تیزکاری قالب ${serviceDie?.code || ''}`}
        subtitle="پس از ثبت سرویس، قالب تا تایید بازبینی ابعادی در وضعیت «منتظر بازبینی QC» قفل می‌ماند."
        tone="warning"
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setServiceDie(null)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="submit"
              form="die-service-form"
              disabled={submitting}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت انجام سرویس'}
            </button>
          </>
        }
      >
        <form id="die-service-form" onSubmit={handleServiceSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">نوع سرویس</label>
            <select
              value={serviceType}
              onChange={e => setServiceType(e.target.value as any)}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            >
              <option value="SHARPENING">تیزکاری سنبه و ماتریس</option>
              <option value="OVERHAUL">اورهال کامل قالب</option>
              <option value="CLEANING">تمیزکاری و روانکاری</option>
              <option value="INSPECTION">بازرسی فنی</option>
            </select>
          </div>
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">نام تکنسین قالب‌ساز *</label>
            <input
              required
              value={serviceTech}
              onChange={e => setServiceTech(e.target.value)}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">شرح اقدامات انجام‌شده</label>
            <textarea
              rows={3}
              value={serviceNotes}
              onChange={e => setServiceNotes(e.target.value)}
              className="w-full p-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
        </form>
      </FioriDialog>

      {/* Post-Service Dimensional Inspection Dialog */}
      <FioriDialog
        isOpen={Boolean(inspectDie)}
        onClose={() => setInspectDie(null)}
        title={`بازبینی ابعادی پس از سرویس — ${inspectDie?.code || ''}`}
        subtitle="فقط در صورت تایید تمام اندازه‌گیری‌ها در بازه مجاز، قالب به وضعیت «آماده نصب روی پرس» بازمی‌گردد."
        tone="positive"
        size="lg"
        footer={
          <>
            <button type="button" onClick={() => setInspectDie(null)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="submit"
              form="die-inspect-form"
              disabled={submitting}
              className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{submitting ? 'در حال ثبت...' : 'ثبت نتیجه بازبینی QC'}</span>
            </button>
          </>
        }
      >
        <form id="die-inspect-form" onSubmit={handleInspectionSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">نام بازرس کنترل کیفیت *</label>
            <input
              required
              value={inspectorName}
              onChange={e => setInspectorName(e.target.value)}
              className="w-full h-9 px-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--fiori-text-primary)]">اندازه‌گیری‌های نمونه (mm)</span>
              <button
                type="button"
                onClick={() =>
                  setMeasurements(prev => [
                    ...prev,
                    { dimensionLabel: '', nominalMm: '0', toleranceMm: '0.1', measuredMm: '0' },
                  ])
                }
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>افزودن ردیف</span>
              </button>
            </div>
            {measurements.map((m, idx) => {
              const nom = Number(m.nominalMm);
              const tol = Number(m.toleranceMm);
              const mea = Number(m.measuredMm);
              const ok = Number.isFinite(nom) && Number.isFinite(tol) && Number.isFinite(mea) && Math.abs(mea - nom) <= tol + 1e-6;
              return (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    required
                    placeholder="نام بعد"
                    value={m.dimensionLabel}
                    onChange={e =>
                      setMeasurements(prev =>
                        prev.map((row, i) => (i === idx ? { ...row, dimensionLabel: e.target.value } : row)),
                      )
                    }
                    className="col-span-4 h-8 px-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="اسمی"
                    value={m.nominalMm}
                    onChange={e =>
                      setMeasurements(prev =>
                        prev.map((row, i) => (i === idx ? { ...row, nominalMm: e.target.value } : row)),
                      )
                    }
                    className="col-span-2 h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="±تلرانس"
                    value={m.toleranceMm}
                    onChange={e =>
                      setMeasurements(prev =>
                        prev.map((row, i) => (i === idx ? { ...row, toleranceMm: e.target.value } : row)),
                      )
                    }
                    className="col-span-2 h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="اندازه واقعی"
                    value={m.measuredMm}
                    onChange={e =>
                      setMeasurements(prev =>
                        prev.map((row, i) => (i === idx ? { ...row, measuredMm: e.target.value } : row)),
                      )
                    }
                    className="col-span-2 h-8 px-2 font-mono tabular-nums bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                  />
                  <div className="col-span-2 flex items-center justify-between gap-1">
                    <FioriObjectStatus tone={ok ? 'positive' : 'negative'} label={ok ? 'مجاز' : 'رد'} />
                    {measurements.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setMeasurements(prev => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-secondary)] mb-1">یادداشت بازرس</label>
            <textarea
              rows={2}
              value={inspectNotes}
              onChange={e => setInspectNotes(e.target.value)}
              className="w-full p-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
            />
          </div>
        </form>
      </FioriDialog>
    </div>
  );
};
