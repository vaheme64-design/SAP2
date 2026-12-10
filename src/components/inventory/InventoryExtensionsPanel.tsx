import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldAlert,
  Clock,
  Warehouse,
  Trash2,
  Wrench,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import {
  FioriKpiStrip,
  FioriDataTable,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
  FioriNumericInput,
  Code,
  DataStateView,
} from '../fiori/ui';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { formatNumber, toPersianDigits } from '../../utils/formatters';

type InvExtTab = 'criticality' | 'coil_fefo' | 'wh_capacity' | 'res_sweep' | 'die_health';
type CriticalityLevel = 'HIGH' | 'MEDIUM' | 'LOW';

interface CriticalityRow {
  partId: string;
  partCode: string;
  partName: string;
  abcXyzCell: string;
  level: CriticalityLevel;
  singleSource: boolean;
  singleDie: boolean;
  lineStopPenalty: boolean;
  onHandQty: number;
  recommendedServiceLevelPct: number;
  safetyTimeDays: number;
  isUncoveredCritical: boolean;
  policyHintFa: string;
}

interface FefoCoilRow {
  coilId: string;
  coilPackNumber: string;
  partCode: string;
  materialGrade: string;
  remainingWeightKg: number;
  receiptDate: string;
  receiptDateJalali: string;
  ageDays: number;
  daysUntilExpiry: number;
  fefoPriorityRank: number;
  status: 'FRESH' | 'AGING_WARNING' | 'CRITICAL_RUST_RISK';
  exceptionMessageFa?: string;
}

interface WarehouseCapAssessment {
  warehouseId: string;
  warehouseName: string;
  maxWeightKg: number;
  maxAreaSqm: number;
  currentWeightKg: number;
  plannedReceiptWeightKg: number;
  projectedWeightKg: number;
  weightUtilizationPct: number;
  projectedAreaSqm: number;
  areaUtilizationPct: number;
  isOverflow: boolean;
  exceptionCode?: 'RECEIVE_CAPACITY';
  recommendationFa: string;
}

interface StaleReservationSweep {
  sweptAtJalali: string;
  expiredFound: number;
  releasedCount: number;
  staleReservationsCount: number;
  staleReservations: Array<{
    id: string;
    reservationNumber: string;
    partCode: string;
    partName: string;
    warehouseId: string;
    quantity: number;
    ageDays: number;
    validUntil?: string;
    isExpired: boolean;
  }>;
}

interface DieHealthRow {
  dieId: string;
  dieCode: string;
  dieName: string;
  partCode: string;
  machineCode: string;
  strokeUsagePct: number;
  meanScrapPct: number;
  latestScrapPct: number;
  thresholdTwoSigmaPct: number;
  sigmaDeviation: number;
  healthStatus: 'HEALTHY' | 'WATCH' | 'PREDICTIVE_PM_REQUIRED';
  alertMessageFa: string;
  closedAction?: {
    closedAtJalali: string;
    closedBy: string;
    actionNote: string;
  };
}

export const InventoryExtensionsPanel: React.FC = () => {
  const { showUndoToast } = useEnterpriseUx();
  const [subTab, setSubTab] = useState<InvExtTab>('criticality');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // PLN-2
  const [critSummary, setCritSummary] = useState({ totalParts: 0, highCriticalCount: 0, uncoveredCriticalCount: 0 });
  const [critItems, setCritItems] = useState<CriticalityRow[]>([]);

  // PLN-3
  const [fefoSummary, setFefoSummary] = useState({ totalActiveCoils: 0, agingWarningsCount: 0, criticalCount: 0 });
  const [fefoCoils, setFefoCoils] = useState<FefoCoilRow[]>([]);

  // PLN-4
  const [whAssessments, setWhAssessments] = useState<WarehouseCapAssessment[]>([]);
  const [editingWh, setEditingWh] = useState<WarehouseCapAssessment | null>(null);
  const [whMaxKg, setWhMaxKg] = useState<number | null>(150000);
  const [whMaxArea, setWhMaxArea] = useState<number | null>(600);

  // PLN-5
  const [sweepData, setSweepData] = useState<StaleReservationSweep | null>(null);
  const [sweeping, setSweeping] = useState(false);

  // PLN-6
  const [dieItems, setDieItems] = useState<DieHealthRow[]>([]);
  const [dieAlertsCount, setDieAlertsCount] = useState(0);
  const [closingDie, setClosingDie] = useState<DieHealthRow | null>(null);
  const [closeNote, setCloseNote] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, fRes, wRes, rRes, dRes] = await Promise.all([
        fetch('/api/planning-control/criticality').then(r => r.json()),
        fetch('/api/planning-control/coil-fefo').then(r => r.json()),
        fetch('/api/planning-control/warehouse-capacity').then(r => r.json()),
        fetch('/api/planning-control/reservations/stale').then(r => r.json()),
        fetch('/api/planning-control/die-health').then(r => r.json()),
      ]);
      if (cRes.success) {
        setCritSummary(cRes.data.summary);
        setCritItems(cRes.data.items);
      }
      if (fRes.success) {
        setFefoSummary({
          totalActiveCoils: fRes.data.totalActiveCoils,
          agingWarningsCount: fRes.data.agingWarningsCount,
          criticalCount: fRes.data.criticalCount,
        });
        setFefoCoils(fRes.data.coils);
      }
      if (wRes.success) {
        setWhAssessments(wRes.data.assessments || []);
      }
      if (rRes.success) {
        setSweepData(rRes.data);
      }
      if (dRes.success) {
        setDieItems(dRes.data.items || []);
        setDieAlertsCount(dRes.data.predictiveAlertsCount || 0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری ابزارهای پیشرفته کنترل موجودی');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleUpdateCriticality = async (row: CriticalityRow, newLevel: CriticalityLevel) => {
    const res = await fetch(`/api/planning-control/criticality/${encodeURIComponent(row.partId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partCode: row.partCode,
        level: newLevel,
        singleSource: row.singleSource,
        singleDie: row.singleDie,
        lineStopPenalty: row.lineStopPenalty,
      }),
    }).then(r => r.json());
    if (res.success) {
      showUndoToast({
        title: `حیاتی‌بودن ${row.partCode} به‌روزرسانی شد`,
        detail: newLevel === 'HIGH' ? 'سیاست ۹۹.۹٪ + زمان اطمینان فعال شد' : `سطح جدید: ${newLevel}`,
        variant: 'success',
      });
      await loadAll();
    }
  };

  const handleSaveWarehouseCap = async () => {
    if (!editingWh) return;
    const res = await fetch(
      `/api/planning-control/warehouse-capacity/${encodeURIComponent(editingWh.warehouseId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          warehouseName: editingWh.warehouseName,
          maxWeightKg: whMaxKg ?? editingWh.maxWeightKg,
          maxAreaSqm: whMaxArea ?? editingWh.maxAreaSqm,
        }),
      }
    ).then(r => r.json());
    if (res.success) {
      setEditingWh(null);
      showUndoToast({
        title: `سقف ظرفیت ${editingWh.warehouseName} ذخیره شد`,
        detail: `${formatNumber(whMaxKg ?? 0)} کیلوگرم · ${formatNumber(whMaxArea ?? 0)} مترمربع`,
        variant: 'success',
      });
      await loadAll();
    }
  };

  const handleRunSweep = async () => {
    setSweeping(true);
    try {
      const res = await fetch('/api/planning-control/reservations/sweep-expired', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thresholdDays: 14,
          reason: 'اجرای دستی جاروی رزروهای منقضی از پنل کنترل موجودی',
        }),
      }).then(r => r.json());
      if (res.success) {
        setSweepData(res.data);
        showUndoToast({
          title: 'جاروی رزروهای منقضی اجرا شد',
          detail: `${toPersianDigits(res.data.releasedCount)} رزرو منقضی آزاد و در AuditLog ثبت گردید`,
          variant: 'success',
        });
      }
    } finally {
      setSweeping(false);
    }
  };

  const handleCloseDieAlert = async () => {
    if (!closingDie || closeNote.trim().length < 3) return;
    const res = await fetch(`/api/planning-control/die-health/${encodeURIComponent(closingDie.dieId)}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionNote: closeNote.trim(),
        closedBy: 'سرپرست نگهداری و تعمیرات قالب',
      }),
    }).then(r => r.json());
    if (res.success) {
      setClosingDie(null);
      setCloseNote('');
      showUndoToast({
        title: `هشدار قالب ${closingDie.dieCode} بسته شد`,
        detail: 'شرح اقدام اصلاحی در سوابق PM ثبت گردید.',
        variant: 'success',
      });
      await loadAll();
    }
  };

  return (
    <div className="space-y-4">
      <div className="fiori-card p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'criticality' as InvExtTab, label: 'بُعد چهارم حیاتی‌بودن (PLN-2)', icon: <ShieldAlert className="w-3.5 h-3.5" /> },
            { id: 'coil_fefo' as InvExtTab, label: 'عمر ورق و FEFO (PLN-3)', icon: <Clock className="w-3.5 h-3.5" /> },
            { id: 'wh_capacity' as InvExtTab, label: 'سقف وزنی/فضایی انبار (PLN-4)', icon: <Warehouse className="w-3.5 h-3.5" /> },
            { id: 'res_sweep' as InvExtTab, label: 'جاروی رزروهای منقضی (PLN-5)', icon: <Trash2 className="w-3.5 h-3.5" /> },
            { id: 'die_health' as InvExtTab, label: 'سلامت پیش‌بینانه قالب +2σ (PLN-6)', icon: <Wrench className="w-3.5 h-3.5" /> },
          ].map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 rounded-[var(--fiori-radius-sm)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                subTab === t.id
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'bg-[var(--fiori-surface-subtle)] text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-surface-hover)]'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="sap-btn-default px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>بروزرسانی</span>
        </button>
      </div>

      <DataStateView loading={loading && critItems.length === 0} error={error} onRetry={loadAll}>
        {/* PLN-2: Criticality Overlay */}
        {subTab === 'criticality' && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                { id: 'cr-total', label: 'کل اقلام پایش‌شده', value: formatNumber(critSummary.totalParts), tone: 'brand' },
                { id: 'cr-high', label: 'اقلام با حیاتی‌بودن بالا (HIGH)', value: formatNumber(critSummary.highCriticalCount), tone: 'critical' },
                {
                  id: 'cr-uncov',
                  label: 'اقلام بحرانی بدون پوشش',
                  value: formatNumber(critSummary.uncoveredCriticalCount),
                  tone: critSummary.uncoveredCriticalCount > 0 ? 'negative' : 'positive',
                },
              ]}
            />
            <FioriDataTable
              viewId="pln2-criticality"
              exportFileName="inventory-criticality-4th-dimension"
              data={critItems}
              rowKey={r => r.partId}
              freezeFirstColumn
              autoPaginate
              defaultPageSize={12}
              columns={[
                { key: 'code', header: 'کد قطعه', render: r => <Code value={r.partCode} /> },
                { key: 'name', header: 'شرح قطعه', render: r => <span className="font-semibold">{r.partName}</span> },
                { key: 'cell', header: 'ABC/XYZ', align: 'center', render: r => <span className="font-bold">{r.abcXyzCell}</span> },
                {
                  key: 'level',
                  header: 'سطح حیاتی‌بودن',
                  align: 'center',
                  render: r => (
                    <select
                      aria-label={`حیاتی‌بودن ${r.partCode}`}
                      value={r.level}
                      onChange={e => handleUpdateCriticality(r, e.target.value as CriticalityLevel)}
                      className="fiori-input h-7 px-2 text-xs"
                    >
                      <option value="HIGH">بحرانی (HIGH)</option>
                      <option value="MEDIUM">متوسط (MEDIUM)</option>
                      <option value="LOW">عادی (LOW)</option>
                    </select>
                  ),
                },
                {
                  key: 'sl',
                  header: 'سطح سرویس مؤثر',
                  align: 'center',
                  render: r => (
                    <span className="tabular-nums font-bold text-[var(--fiori-brand)]">
                      {toPersianDigits(r.recommendedServiceLevelPct)}٪
                    </span>
                  ),
                },
                {
                  key: 'st',
                  header: 'زمان اطمینان (Safety Time)',
                  align: 'center',
                  render: r => <span className="tabular-nums">{toPersianDigits(r.safetyTimeDays)} روز</span>,
                },
                {
                  key: 'cov',
                  header: 'وضعیت پوشش',
                  align: 'center',
                  render: r =>
                    r.isUncoveredCritical ? (
                      <FioriObjectStatus tone="negative" label="بحرانی بدون پوشش" />
                    ) : (
                      <FioriObjectStatus tone="positive" label="تحت پوشش" icon={false} />
                    ),
                },
                {
                  key: 'note',
                  header: 'قاعده سیاست اعمال‌شده',
                  render: r => <span className="text-xs text-[var(--fiori-text-secondary)]">{r.policyHintFa}</span>,
                },
              ]}
            />
          </div>
        )}

        {/* PLN-3: Coil Shelf-Life & FEFO */}
        {subTab === 'coil_fefo' && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                { id: 'f-tot', label: 'کلاف‌های فعال در انبار', value: formatNumber(fefoSummary.totalActiveCoils), tone: 'brand' },
                { id: 'f-warn', label: 'کلاف‌های راکد / نیازمند مصرف سریع', value: formatNumber(fefoSummary.agingWarningsCount), tone: fefoSummary.agingWarningsCount > 0 ? 'critical' : 'positive' },
                { id: 'f-crit', label: 'ریسک زنگ‌زدگی / فساد سطحی', value: formatNumber(fefoSummary.criticalCount), tone: fefoSummary.criticalCount > 0 ? 'negative' : 'positive' },
              ]}
            />
            <FioriDataTable
              viewId="pln3-coil-fefo"
              exportFileName="physical-coils-fefo-aging"
              data={fefoCoils}
              rowKey={r => r.coilId}
              autoPaginate
              defaultPageSize={12}
              columns={[
                {
                  key: 'rank',
                  header: 'اولویت FEFO',
                  align: 'center',
                  render: r => (
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[var(--fiori-brand-tint)] text-[var(--fiori-brand)] text-xs font-bold tabular-nums">
                      {toPersianDigits(r.fefoPriorityRank)}
                    </span>
                  ),
                },
                { key: 'code', header: 'شماره کلاف / بسته', render: r => <Code value={r.coilPackNumber} /> },
                { key: 'part', header: 'گرید ورق / کد کالا', render: r => <span className="font-semibold">{r.materialGrade} {r.partCode ? `(${r.partCode})` : ''}</span> },
                {
                  key: 'wt',
                  header: 'وزن باقی‌مانده (کیلوگرم)',
                  align: 'center',
                  render: r => <span className="tabular-nums font-bold">{formatNumber(r.remainingWeightKg)}</span>,
                },
                {
                  key: 'days',
                  header: 'سن توقف در انبار',
                  align: 'center',
                  render: r => <span className="tabular-nums">{toPersianDigits(r.ageDays)} روز</span>,
                },
                {
                  key: 'st',
                  header: 'وضعیت کیفی / ماندگاری',
                  align: 'center',
                  render: r => (
                    <FioriObjectStatus
                      tone={r.status === 'CRITICAL_RUST_RISK' ? 'negative' : r.status === 'AGING_WARNING' ? 'critical' : 'positive'}
                      label={
                        r.status === 'CRITICAL_RUST_RISK'
                          ? 'خطر اکسیداسیون/زنگ‌زدگی'
                          : r.status === 'AGING_WARNING'
                          ? 'هشدار ماندگاری'
                          : 'سالم (عادی)'
                      }
                    />
                  ),
                },
                { key: 'rec', header: 'توضیح / هشدار FEFO', render: r => <span className="text-xs">{r.exceptionMessageFa || `تاریخ رسید: ${r.receiptDateJalali}`}</span> },
              ]}
            />
          </div>
        )}

        {/* PLN-4: Warehouse Weight & Space Capacity */}
        {subTab === 'wh_capacity' && (
          <div className="space-y-4">
            {whAssessments.some(w => w.isOverflow) && (
              <FioriMessageStrip tone="warning" title="هشدار استثنای ظرفیت رسید (RECEIVE_CAPACITY)">
                ظرفیت وزنی یا فضایی حداقل یک انبار در رسید برنامه‌ریزی‌شده آتی از ۱۰۰٪ عبور می‌کند. پیشنهاد سرریز به انبار جایگزین زیر هر کارت درج شده است.
              </FioriMessageStrip>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {whAssessments.map(wh => (
                <div key={wh.warehouseId} className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <Code value={wh.warehouseId} />
                      <div className="font-bold text-sm text-[var(--fiori-text-primary)] mt-1">{wh.warehouseName}</div>
                    </div>
                    <FioriObjectStatus
                      tone={wh.isOverflow ? 'negative' : wh.weightUtilizationPct > 85 ? 'critical' : 'positive'}
                      label={wh.isOverflow ? 'سرریز (RECEIVE_CAPACITY)' : `${toPersianDigits(wh.weightUtilizationPct)}٪ وزن`}
                    />
                  </div>
                  <div className="space-y-1.5 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <span>وزن پیش‌بینی‌شده پس از رسید:</span>
                      <strong>
                        {formatNumber(wh.projectedWeightKg)} / {formatNumber(wh.maxWeightKg)} کیلوگرم
                      </strong>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--fiori-border-subtle)] overflow-hidden">
                      <div
                        className={`h-full ${wh.isOverflow ? 'bg-[var(--fiori-negative)]' : 'bg-[var(--fiori-brand)]'}`}
                        style={{ width: `${Math.min(100, wh.weightUtilizationPct)}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[var(--fiori-text-secondary)]">
                      <span>فضای اشغالی برآوردی:</span>
                      <span>
                        {formatNumber(wh.projectedAreaSqm)} / {formatNumber(wh.maxAreaSqm)} مترمربع ({toPersianDigits(wh.areaUtilizationPct)}٪)
                      </span>
                    </div>
                  </div>
                  <p className="text-[11.5px] text-[var(--fiori-text-secondary)] bg-[var(--fiori-surface-subtle)] p-2 rounded">
                    {wh.recommendationFa}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingWh(wh);
                      setWhMaxKg(wh.maxWeightKg);
                      setWhMaxArea(wh.maxAreaSqm);
                    }}
                    className="sap-btn-default w-full py-1.5 text-xs cursor-pointer"
                  >
                    تنظیم سقف وزنی و فضایی
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PLN-5: Stale & Expired Reservations Sweep */}
        {subTab === 'res_sweep' && sweepData && (
          <div className="space-y-4">
            <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                  گزارش «رزروهای قدیمی» و جاروی آزادسازی خودکار رزروهای منقضی (PLN-5)
                </h3>
                <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                  آخرین پایش: {sweepData.sweptAtJalali} · تمام آزادسازی‌ها با دلیل مشخص در SystemAuditLog ثبت می‌شوند.
                </p>
              </div>
              <button
                type="button"
                disabled={sweeping}
                onClick={handleRunSweep}
                className="sap-btn-emphasized px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{sweeping ? 'در حال آزادسازی...' : 'اجرای جاروی رزروهای منقضی'}</span>
              </button>
            </div>

            <FioriKpiStrip
              items={[
                { id: 'sw-exp', label: 'رزروهای منقضی شناسایی‌شده', value: toPersianDigits(sweepData.expiredFound), tone: sweepData.expiredFound > 0 ? 'negative' : 'positive' },
                { id: 'sw-rel', label: 'آزادشده در آخرین اجرا', value: toPersianDigits(sweepData.releasedCount), tone: 'positive' },
                { id: 'sw-stale', label: 'رزروهای قدیمی بالای ۱۴ روز', value: toPersianDigits(sweepData.staleReservationsCount), tone: sweepData.staleReservationsCount > 0 ? 'critical' : 'neutral' },
              ]}
            />

            <FioriDataTable
              viewId="pln5-stale-reservations"
              exportFileName="stale-expired-reservations"
              data={sweepData.staleReservations}
              rowKey={r => r.id}
              emptyState={<span className="text-xs text-[var(--fiori-text-secondary)]">هیچ رزرو منقضی یا قدیمی بالای ۱۴ روز یافت نشد.</span>}
              columns={[
                { key: 'num', header: 'شماره رزرو', render: r => <Code value={r.reservationNumber} /> },
                { key: 'part', header: 'قطعه', render: r => <span className="font-semibold">{r.partName} ({r.partCode})</span> },
                { key: 'wh', header: 'انبار', align: 'center', render: r => <span>{r.warehouseId}</span> },
                { key: 'qty', header: 'مقدار رزرو', align: 'center', render: r => <span className="tabular-nums font-bold">{formatNumber(r.quantity)}</span> },
                { key: 'age', header: 'عمر رزرو (روز)', align: 'center', render: r => <span className="tabular-nums">{toPersianDigits(r.ageDays)} روز</span> },
                {
                  key: 'st',
                  header: 'وضعیت اعتبار',
                  align: 'center',
                  render: r =>
                    r.isExpired ? (
                      <FioriObjectStatus tone="negative" label="منقضی (آماده آزادسازی)" />
                    ) : (
                      <FioriObjectStatus tone="critical" label="قدیمی (نیازمند بررسی)" />
                    ),
                },
              ]}
            />
          </div>
        )}

        {/* PLN-6: Die Health Predictive PM (+2σ Scrap Trend) */}
        {subTab === 'die_health' && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                { id: 'dh-tot', label: 'قالب‌های تحت پایش ضایعات', value: toPersianDigits(dieItems.length), tone: 'brand' },
                {
                  id: 'dh-al',
                  label: 'هشدار PM پیش‌بینانه (+2σ باز)',
                  value: toPersianDigits(dieAlertsCount),
                  tone: dieAlertsCount > 0 ? 'negative' : 'positive',
                },
              ]}
            />
            <FioriDataTable
              viewId="pln6-die-health"
              exportFileName="die-health-predictive-pm"
              data={dieItems}
              rowKey={r => r.dieId}
              columns={[
                { key: 'code', header: 'کد قالب', render: r => <Code value={r.dieCode} /> },
                { key: 'name', header: 'نام قالب / ایستگاه', render: r => <div><div className="font-semibold">{r.dieName}</div><div className="text-[11px] text-[var(--fiori-text-muted)]">{r.machineCode}</div></div> },
                { key: 'stroke', header: 'مصرف عمر ضربه', align: 'center', render: r => <span className="tabular-nums">{toPersianDigits(r.strokeUsagePct)}٪</span> },
                {
                  key: 'scrap',
                  header: 'ضایعات اخیر vs میانگین',
                  align: 'center',
                  render: r => (
                    <span className="tabular-nums font-semibold">
                      {toPersianDigits(r.latestScrapPct)}٪ (میانگین {toPersianDigits(r.meanScrapPct)}٪ · آستانه 2σ: {toPersianDigits(r.thresholdTwoSigmaPct)}٪)
                    </span>
                  ),
                },
                {
                  key: 'st',
                  header: 'وضعیت سلامت قالب',
                  align: 'center',
                  render: r =>
                    r.closedAction ? (
                      <FioriObjectStatus tone="positive" label={`بسته‌شده (${r.closedAction.closedAtJalali})`} />
                    ) : r.healthStatus === 'PREDICTIVE_PM_REQUIRED' ? (
                      <FioriObjectStatus tone="negative" label={`نیاز فوری به PM (+${toPersianDigits(r.sigmaDeviation)}σ)`} />
                    ) : (
                      <FioriObjectStatus tone="positive" label="پایدار" icon={false} />
                    ),
                },
                {
                  key: 'act',
                  header: 'اقدام اصلاحی',
                  render: r =>
                    r.closedAction ? (
                      <span className="text-xs text-[var(--fiori-text-secondary)]">{r.closedAction.actionNote}</span>
                    ) : r.healthStatus === 'PREDICTIVE_PM_REQUIRED' ? (
                      <button
                        type="button"
                        onClick={() => setClosingDie(r)}
                        className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>ثبت اقدام و بستن هشدار</span>
                      </button>
                    ) : (
                      <span className="text-xs text-[var(--fiori-text-muted)]">{r.alertMessageFa}</span>
                    ),
                },
              ]}
            />
          </div>
        )}
      </DataStateView>

      {/* Warehouse Capacity Dialog */}
      <FioriDialog
        isOpen={Boolean(editingWh)}
        onClose={() => setEditingWh(null)}
        title={`تنظیم سقف وزنی و فضایی — ${editingWh?.warehouseName || ''}`}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditingWh(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button type="button" onClick={handleSaveWarehouseCap} className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer">
              ذخیره سقف ظرفیت
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <FioriNumericInput label="سقف وزن مجاز انبار" value={whMaxKg} onChange={setWhMaxKg} min={100} unit="کیلوگرم" />
          <FioriNumericInput label="سقف مساحت انبار" value={whMaxArea} onChange={setWhMaxArea} min={10} unit="مترمربع" />
        </div>
      </FioriDialog>

      {/* Close Die Predictive PM Alert Dialog */}
      <FioriDialog
        isOpen={Boolean(closingDie)}
        onClose={() => setClosingDie(null)}
        title={`ثبت اقدام اصلاحی PM — قالب ${closingDie?.dieCode || ''}`}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setClosingDie(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button
              type="button"
              disabled={closeNote.trim().length < 3}
              onClick={handleCloseDieAlert}
              className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              ثبت اقدام و بستن هشدار
            </button>
          </div>
        }
      >
        <div className="space-y-2.5 text-xs">
          {closingDie && (
            <div className="p-2.5 rounded bg-[var(--fiori-surface-subtle)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--fiori-negative)] shrink-0 mt-0.5" />
              <span>{closingDie.alertMessageFa}</span>
            </div>
          )}
          <div>
            <label className="block font-semibold mb-1">شرح اقدام اصلاحی نگهداری و تعمیرات (الزامی)</label>
            <textarea
              rows={3}
              value={closeNote}
              onChange={e => setCloseNote(e.target.value)}
              placeholder="مثال: سنگ‌زنی لبه برش پانچ و تنظیم مجدد لق‌گیری راهنمای قالب انجام شد."
              className="fiori-input w-full p-2 text-xs"
            />
          </div>
        </div>
      </FioriDialog>
    </div>
  );
};
