import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  RefreshCw,
  Printer,
  RotateCw,
  CalendarCheck2,
  ShieldCheck,
  Clock4,
  Target,
  Zap,
} from 'lucide-react';
import {
  DataStateView,
  FioriObjectStatus,
  A4PrintDocumentLayout,
} from '../fiori/ui';
import { formatNumber, toPersianDigits } from '../../utils/formatters';

interface FlowKpisPayload {
  inventoryTurnover: {
    value: number;
    dosDays: number;
    targetTurnover: number;
    trend: number[];
    labels: string[];
  };
  scheduleAdherence: {
    valuePct: number;
    targetPct: number;
    trend: number[];
    labels: string[];
  };
  firstPassYield: {
    valuePct: number;
    targetPct: number;
    scrapQty: number;
    reworkQty: number;
    trend: number[];
    labels: string[];
  };
  lateOrderRatio: {
    valuePct: number;
    targetMaxPct: number;
    lateOrdersCount: number;
    totalOrdersCount: number;
    trend: number[];
    labels: string[];
  };
}

interface ExtendedFlowKpisPayload {
  dailyExactScheduleAdherence: {
    valuePct: number;
    earlyProductionTrapPct: number;
    lateCount: number;
    exactDayCount: number;
    evaluatedCount: number;
    targetPct: number;
    trend: number[];
    labels: string[];
  };
  sapcoChangeResponseTime: {
    valueHours: number;
    avgHours: number;
    targetMaxHours: number;
    trend: number[];
    labels: string[];
  };
}

const SparklineSvg: React.FC<{
  values: number[];
  stroke: string;
}> = ({ values, stroke }) => {
  if (!values || values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 220;
  const h = 54;
  const pad = 6;
  const points = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-full h-14 overflow-visible"
      role="img"
      aria-label="نمودار روند شش‌ماهه شاخص"
    >
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(' ')}
      />
      {values.map((v, i) => {
        const x = pad + (i / (values.length - 1)) * (w - pad * 2);
        const y = h - pad - ((v - min) / span) * (h - pad * 2);
        const isLast = i === values.length - 1;
        return (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={isLast ? 3.5 : 2}
            fill={isLast ? stroke : '#ffffff'}
            stroke={stroke}
            strokeWidth={1.6}
          />
        );
      })}
    </svg>
  );
};

export const FlowKpiDashboardView: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kpis, setKpis] = useState<FlowKpisPayload | null>(null);
  const [extKpis, setExtKpis] = useState<ExtendedFlowKpisPayload | null>(null);
  const [showPrint, setShowPrint] = useState(false);

  const loadKpis = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, extRes] = await Promise.all([
        fetch('/api/planning-control/procurement-otif-kpi').then(r => r.json()),
        fetch('/api/planning-control/extended-flow-kpis')
          .then(r => r.json())
          .catch(() => ({ success: false })),
      ]);
      if (!res.success) throw new Error(res.error || 'خطا در دریافت شاخص‌های جریان تولید');
      setKpis(res.data?.flowKpis || null);
      if (extRes?.success && extRes?.data) {
        setExtKpis(extRes.data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با سرور گزارش شاخص‌ها');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadKpis();
  }, [loadKpis]);

  return (
    <div className="space-y-4">
      <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--fiori-text-primary)] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--fiori-brand)]" />
            داشبورد اجرایی شاخص‌های جریان تولید و زنجیره تأمین (PL-15 / PLN-7)
          </h2>
          <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
            پایش روند شش‌ماهه گردش موجودی، انطباق دقیق روزانه (با تفکیک تولید زودهنگام)، زمان پاسخ به تغییر برنامه ساپکو، FPY و سفارشات معوق
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrint(p => !p)}
            className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{showPrint ? 'بازگشت به داشبورد' : 'گزارش رسمی A4'}</span>
          </button>
          <button
            type="button"
            onClick={loadKpis}
            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      </div>

      <DataStateView
        loading={loading && !kpis}
        error={error}
        errorCode="ERR-FLOW-KPI"
        onRetry={loadKpis}
        isEmpty={!loading && !kpis}
      >
        {kpis &&
          (showPrint ? (
            <div className="fiori-card p-5">
              <A4PrintDocumentLayout
                documentTitle="گزارش مدیریتی شاخص‌های جریان تولید و موجودی (Executive Flow KPIs)"
                documentNumber="KPI-FLOW-1405"
                metaFields={[
                  {
                    label: 'گردش موجودی / DOS',
                    value: `${toPersianDigits(kpis.inventoryTurnover.value)} بار · ${toPersianDigits(kpis.inventoryTurnover.dosDays)} روز`,
                  },
                  {
                    label: 'انطباق با برنامه تولید',
                    value: `${toPersianDigits(kpis.scheduleAdherence.valuePct)}٪`,
                  },
                  {
                    label: 'انطباق دقیق روزانه (بدون تله زودتولیدی)',
                    value: extKpis
                      ? `${toPersianDigits(extKpis.dailyExactScheduleAdherence.valuePct)}٪ (تولید زودهنگام: ${toPersianDigits(extKpis.dailyExactScheduleAdherence.earlyProductionTrapPct)}٪)`
                      : '—',
                  },
                  {
                    label: 'زمان پاسخ به تغییر برنامه ساپکو',
                    value: extKpis
                      ? `${toPersianDigits(extKpis.sapcoChangeResponseTime.valueHours)} ساعت (سقف ${toPersianDigits(extKpis.sapcoChangeResponseTime.targetMaxHours)} ساعت)`
                      : '—',
                  },
                  {
                    label: 'کیفیت بار اول (FPY)',
                    value: `${toPersianDigits(kpis.firstPassYield.valuePct)}٪`,
                  },
                  {
                    label: 'نسبت سفارشات معوق',
                    value: `${toPersianDigits(kpis.lateOrderRatio.valuePct)}٪`,
                  },
                ]}
              >
                <table className="w-full text-xs border-collapse border border-[#c2ccd6] tabular-nums">
                  <thead>
                    <tr className="bg-[#f5f6f7]">
                      <th className="border border-[#c2ccd6] p-2 text-right">ماه</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">گردش موجودی</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">انطباق برنامه (٪)</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">انطباق دقیق روز (٪)</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">پاسخ ساپکو (ساعت)</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">FPY (٪)</th>
                      <th className="border border-[#c2ccd6] p-2 text-center">سفارشات معوق (٪)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kpis.inventoryTurnover.labels.map((label, i) => (
                      <tr key={label}>
                        <td className="border border-[#c2ccd6] p-2 font-semibold">{label}</td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(kpis.inventoryTurnover.trend[i])}
                        </td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(kpis.scheduleAdherence.trend[i])}٪
                        </td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {extKpis?.dailyExactScheduleAdherence.trend[i] !== undefined
                            ? `${toPersianDigits(extKpis.dailyExactScheduleAdherence.trend[i])}٪`
                            : '—'}
                        </td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {extKpis?.sapcoChangeResponseTime.trend[i] !== undefined
                            ? `${toPersianDigits(extKpis.sapcoChangeResponseTime.trend[i])} ساعت`
                            : '—'}
                        </td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(kpis.firstPassYield.trend[i])}٪
                        </td>
                        <td className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(kpis.lateOrderRatio.trend[i])}٪
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </A4PrintDocumentLayout>
            </div>
          ) : (
            <div className="space-y-4">
              {/* 6 Executive Trend Tiles (4 Core + 2 PLN-7 Complementary) */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {/* Tile 1: Inventory Turnover & DOS */}
                <div className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs text-[var(--fiori-text-secondary)]">گردش موجودی و DOS</div>
                      <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                        {toPersianDigits(kpis.inventoryTurnover.value)}×
                      </div>
                    </div>
                    <RotateCw className="w-4 h-4 text-[var(--fiori-brand)] shrink-0 mt-1" />
                  </div>
                  <SparklineSvg values={kpis.inventoryTurnover.trend} stroke="#0064d9" />
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                    <span>روزهای موجودی: <strong>{toPersianDigits(kpis.inventoryTurnover.dosDays)} روز</strong></span>
                    <FioriObjectStatus
                      tone={
                        kpis.inventoryTurnover.value >= kpis.inventoryTurnover.targetTurnover
                          ? 'positive'
                          : 'critical'
                      }
                      label={`هدف: ${toPersianDigits(kpis.inventoryTurnover.targetTurnover)}×`}
                      icon={false}
                    />
                  </div>
                </div>

                {/* Tile 2: Schedule Adherence */}
                <div className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs text-[var(--fiori-text-secondary)]">انطباق با برنامه تولید</div>
                      <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                        {toPersianDigits(kpis.scheduleAdherence.valuePct)}٪
                      </div>
                    </div>
                    <CalendarCheck2 className="w-4 h-4 text-[var(--fiori-positive)] shrink-0 mt-1" />
                  </div>
                  <SparklineSvg values={kpis.scheduleAdherence.trend} stroke="#107e3e" />
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                    <span>عملکرد واقعی مقابل برنامه</span>
                    <FioriObjectStatus
                      tone={
                        kpis.scheduleAdherence.valuePct >= kpis.scheduleAdherence.targetPct
                          ? 'positive'
                          : 'critical'
                      }
                      label={`هدف: ${toPersianDigits(kpis.scheduleAdherence.targetPct)}٪`}
                      icon={false}
                    />
                  </div>
                </div>

                {/* Tile 3: First Pass Yield (FPY) */}
                <div className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs text-[var(--fiori-text-secondary)]">کیفیت بار اول (FPY)</div>
                      <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                        {toPersianDigits(kpis.firstPassYield.valuePct)}٪
                      </div>
                    </div>
                    <ShieldCheck className="w-4 h-4 text-[var(--fiori-brand)] shrink-0 mt-1" />
                  </div>
                  <SparklineSvg values={kpis.firstPassYield.trend} stroke="#0a6ed1" />
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                    <span>ضایعات: {formatNumber(kpis.firstPassYield.scrapQty)} · دوباره‌کاری: {formatNumber(kpis.firstPassYield.reworkQty)}</span>
                    <FioriObjectStatus
                      tone={
                        kpis.firstPassYield.valuePct >= kpis.firstPassYield.targetPct
                          ? 'positive'
                          : 'critical'
                      }
                      label={`هدف: ${toPersianDigits(kpis.firstPassYield.targetPct)}٪`}
                      icon={false}
                    />
                  </div>
                </div>

                {/* Tile 4: Late Order Ratio */}
                <div className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs text-[var(--fiori-text-secondary)]">نسبت سفارشات معوق</div>
                      <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                        {toPersianDigits(kpis.lateOrderRatio.valuePct)}٪
                      </div>
                    </div>
                    <Clock4 className="w-4 h-4 text-[var(--fiori-critical)] shrink-0 mt-1" />
                  </div>
                  <SparklineSvg values={kpis.lateOrderRatio.trend} stroke="#c85a00" />
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                    <span>معوق: {toPersianDigits(kpis.lateOrderRatio.lateOrdersCount)} از {toPersianDigits(kpis.lateOrderRatio.totalOrdersCount)}</span>
                    <FioriObjectStatus
                      tone={
                        kpis.lateOrderRatio.valuePct <= kpis.lateOrderRatio.targetMaxPct
                          ? 'positive'
                          : 'negative'
                      }
                      label={`سقف مجاز: ${toPersianDigits(kpis.lateOrderRatio.targetMaxPct)}٪`}
                      icon={false}
                    />
                  </div>
                </div>

                {/* Tile 5 (PLN-7): Daily Exact Schedule Adherence with Early-Production Trap % */}
                {extKpis && (
                  <div className="fiori-card p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs text-[var(--fiori-text-secondary)]">
                          انطباق دقیق در روز مقرر (ضد تولید زودهنگام)
                        </div>
                        <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                          {toPersianDigits(extKpis.dailyExactScheduleAdherence.valuePct)}٪
                        </div>
                      </div>
                      <Target className="w-4 h-4 text-[var(--fiori-positive)] shrink-0 mt-1" />
                    </div>
                    <SparklineSvg
                      values={extKpis.dailyExactScheduleAdherence.trend}
                      stroke="#107e3e"
                    />
                    <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                      <span>
                        تله تولید زودهنگام:{' '}
                        <strong className="text-[var(--fiori-critical)]">
                          {toPersianDigits(extKpis.dailyExactScheduleAdherence.earlyProductionTrapPct)}٪
                        </strong>
                      </span>
                      <FioriObjectStatus
                        tone={
                          extKpis.dailyExactScheduleAdherence.valuePct >=
                          extKpis.dailyExactScheduleAdherence.targetPct
                            ? 'positive'
                            : 'critical'
                        }
                        label={`هدف: ${toPersianDigits(extKpis.dailyExactScheduleAdherence.targetPct)}٪`}
                        icon={false}
                      />
                    </div>
                  </div>
                )}

                {/* Tile 6 (PLN-7): SAPCO Schedule Change Response Time */}
                {extKpis && (
                  <div className="fiori-card p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs text-[var(--fiori-text-secondary)]">
                          زمان پاسخ به تغییر برنامه ساپکو (ساعت)
                        </div>
                        <div className="text-2xl font-bold tabular-nums text-[var(--fiori-text-primary)] mt-0.5">
                          {toPersianDigits(extKpis.sapcoChangeResponseTime.valueHours)} ساعت
                        </div>
                      </div>
                      <Zap className="w-4 h-4 text-[var(--fiori-brand)] shrink-0 mt-1" />
                    </div>
                    <SparklineSvg
                      values={extKpis.sapcoChangeResponseTime.trend}
                      stroke="#0064d9"
                    />
                    <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                      <span>
                        میانگین ۶ ماه:{' '}
                        <strong>{toPersianDigits(extKpis.sapcoChangeResponseTime.avgHours)} ساعت</strong>
                      </span>
                      <FioriObjectStatus
                        tone={
                          extKpis.sapcoChangeResponseTime.valueHours <=
                          extKpis.sapcoChangeResponseTime.targetMaxHours
                            ? 'positive'
                            : 'negative'
                        }
                        label={`سقف: ${toPersianDigits(extKpis.sapcoChangeResponseTime.targetMaxHours)} ساعت`}
                        icon={false}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Monthly Trend Matrix */}
              <div className="fiori-card p-4">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] mb-3">
                  جدول روند شش‌ماهه شاخص‌های جریان تولید و چابکی پاسخ
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-[var(--fiori-border)] text-[var(--fiori-text-secondary)]">
                        <th className="py-2 px-3 text-right">دوره ماهانه</th>
                        <th className="py-2 px-3 text-center">گردش موجودی (بار/سال)</th>
                        <th className="py-2 px-3 text-center">انطباق با برنامه (٪)</th>
                        <th className="py-2 px-3 text-center">انطباق دقیق روز (٪)</th>
                        <th className="py-2 px-3 text-center">پاسخ تغییر ساپکو (ساعت)</th>
                        <th className="py-2 px-3 text-center">کیفیت بار اول FPY (٪)</th>
                        <th className="py-2 px-3 text-center">نسبت سفارشات معوق (٪)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {kpis.inventoryTurnover.labels.map((m, idx) => (
                        <tr
                          key={m}
                          className="border-b border-[var(--fiori-border-subtle)] hover:bg-[var(--fiori-surface-hover)]"
                        >
                          <td className="py-2 px-3 font-semibold">{m}</td>
                          <td className="py-2 px-3 text-center font-medium">
                            {toPersianDigits(kpis.inventoryTurnover.trend[idx])}×
                          </td>
                          <td className="py-2 px-3 text-center font-medium">
                            {toPersianDigits(kpis.scheduleAdherence.trend[idx])}٪
                          </td>
                          <td className="py-2 px-3 text-center font-medium">
                            {extKpis?.dailyExactScheduleAdherence.trend[idx] !== undefined
                              ? `${toPersianDigits(extKpis.dailyExactScheduleAdherence.trend[idx])}٪`
                              : '—'}
                          </td>
                          <td className="py-2 px-3 text-center font-medium">
                            {extKpis?.sapcoChangeResponseTime.trend[idx] !== undefined
                              ? `${toPersianDigits(extKpis.sapcoChangeResponseTime.trend[idx])} ساعت`
                              : '—'}
                          </td>
                          <td className="py-2 px-3 text-center font-medium">
                            {toPersianDigits(kpis.firstPassYield.trend[idx])}٪
                          </td>
                          <td className="py-2 px-3 text-center font-medium">
                            {toPersianDigits(kpis.lateOrderRatio.trend[idx])}٪
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ))}
      </DataStateView>
    </div>
  );
};
