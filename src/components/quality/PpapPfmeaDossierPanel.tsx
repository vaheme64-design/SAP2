import React, { useCallback, useEffect, useState } from 'react';
import {
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import type { Part } from '../../types/inventory';
import {
  CONTROL_PLAN_STATUS_LABELS_FA,
  DEFAULT_PPAP_18_ELEMENTS,
  PPAP_STATUS_LABELS_FA,
  type PartQualityEngineeringDossierDto,
  type PfmeaRiskItem,
  type PpapDocumentChecklistItem,
  type PpapStatusType,
} from '../../types/qualityIatf';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface PpapPfmeaDossierPanelProps {
  parts: Part[];
  actorName: string;
}

export const PpapPfmeaDossierPanel: React.FC<PpapPfmeaDossierPanelProps> = ({ parts, actorName }) => {
  const [dossiers, setDossiers] = useState<PartQualityEngineeringDossierDto[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<string>(parts[0]?.id || '');
  const [customerName, setCustomerName] = useState('ساپکو');
  const [ppapLevel, setPpapLevel] = useState(3);
  const [ppapStatus, setPpapStatus] = useState<PpapStatusType>('NOT_STARTED');
  const [pswNumber, setPswNumber] = useState('');
  const [pswDate, setPswDate] = useState('');
  const [cpVersion, setCpVersion] = useState('V1.0');
  const [cpStatus, setCpStatus] = useState<'DRAFT' | 'REVIEW' | 'APPROVED'>('DRAFT');
  const [pfmeaVersion, setPfmeaVersion] = useState('V1.0');
  const [pfmeaItems, setPfmeaItems] = useState<PfmeaRiskItem[]>([]);
  const [checklist, setChecklist] = useState<PpapDocumentChecklistItem[]>(DEFAULT_PPAP_18_ELEMENTS);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const loadDossiers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/quality-iatf/dossiers');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success && Array.isArray(json.data)) {
        setDossiers(json.data);
      }
    } catch {
      setMessage({ tone: 'error', text: 'خطا در دریافت لیست پرونده‌های PPAP/PFMEA' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDossiers();
  }, [loadDossiers]);

  useEffect(() => {
    if (!selectedPartId) return;
    const found = dossiers.find(d => d.partId === selectedPartId);
    if (found) {
      setCustomerName(found.customerName);
      setPpapLevel(found.ppapLevel);
      setPpapStatus(found.ppapStatus);
      setPswNumber(found.pswNumber || '');
      setPswDate(found.pswDate ? found.pswDate.slice(0, 10) : '');
      setCpVersion(found.controlPlanVersion || 'V1.0');
      setCpStatus((found.controlPlanStatus as any) || 'DRAFT');
      setPfmeaVersion(found.pfmeaVersion || 'V1.0');
      setPfmeaItems(found.pfmeaItems || []);
      setChecklist(found.documentsChecklist?.length ? found.documentsChecklist : DEFAULT_PPAP_18_ELEMENTS);
    } else {
      setCustomerName('ساپکو');
      setPpapLevel(3);
      setPpapStatus('NOT_STARTED');
      setPswNumber('');
      setPswDate('');
      setCpVersion('V1.0');
      setCpStatus('DRAFT');
      setPfmeaVersion('V1.0');
      setPfmeaItems([]);
      setChecklist(DEFAULT_PPAP_18_ELEMENTS);
    }
  }, [selectedPartId, dossiers]);

  const handleSave = async () => {
    if (!selectedPartId) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/quality-iatf/dossiers/${encodeURIComponent(selectedPartId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName,
          ppapLevel,
          ppapStatus,
          pswNumber: pswNumber.trim() || null,
          pswDate: pswDate || null,
          controlPlanVersion: cpVersion.trim() || null,
          controlPlanStatus: cpStatus,
          pfmeaVersion: pfmeaVersion.trim() || null,
          pfmeaItems,
          documentsChecklist: checklist,
          updatedBy: actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ذخیره پرونده ناموفق بود.');
      await loadDossiers();
      setMessage({
        tone: 'success',
        text: `پرونده PPAP/PFMEA قطعه ذخیره شد (بیشترین امتیاز ریسک RPN: ${toPersianDigits(json.data.maxRpn)}).`,
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ذخیره پرونده PPAP/PFMEA' });
    } finally {
      setSaving(false);
    }
  };

  const addPfmeaRow = () => {
    setPfmeaItems(prev => [
      ...prev,
      {
        id: `pfmea-${Date.now()}`,
        processStep: 'پرسکاری',
        failureMode: '',
        effect: '',
        cause: '',
        severity: 6,
        occurrence: 3,
        detection: 3,
        rpn: 54,
        currentControls: '',
        recommendedAction: '',
        owner: actorName,
        status: 'OPEN',
      },
    ]);
  };

  const updatePfmea = (id: string, patch: Partial<PfmeaRiskItem>) => {
    setPfmeaItems(prev =>
      prev.map(item => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        next.rpn = next.severity * next.occurrence * next.detection;
        return next;
      }),
    );
  };

  const maxRpn = pfmeaItems.reduce((m, i) => Math.max(m, i.severity * i.occurrence * i.detection), 0);

  return (
    <div dir="rtl" className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-[var(--fiori-brand)]" />
          <div>
            <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
              پرونده مهندسی کیفیت قطعات (PPAP / PSW / Control Plan / PFMEA)
            </h3>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              محاسبه خودکار RPN = S × O × D · پایش ۱۸ مدرک استاندارد PPAP و سطح تاییدیه ساپکو / مشتری
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={selectedPartId}
            onChange={e => setSelectedPartId(e.target.value)}
            className="h-8 px-2.5 text-xs bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] min-w-[220px]"
          >
            {parts.map(p => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={handleSave} disabled={saving || !selectedPartId} className="sap-btn-emphasized h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'در حال ذخیره...' : 'ذخیره پرونده'}</span>
          </button>
          <button type="button" onClick={loadDossiers} className="sap-btn-standard h-8 px-2.5 text-xs cursor-pointer" aria-label="بروزرسانی">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-4 text-xs">
        {message && (
          <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
            {message.text}
          </FioriMessageStrip>
        )}

        {/* Header Fields */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">مشتری</label>
            <input value={customerName} onChange={e => setCustomerName(e.target.value)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">سطح PPAP</label>
            <select value={ppapLevel} onChange={e => setPpapLevel(Number(e.target.value))} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              {[1, 2, 3, 4, 5].map(l => (
                <option key={l} value={l}>سطح {toPersianDigits(l)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">وضعیت تاییدیه PPAP</label>
            <select value={ppapStatus} onChange={e => setPpapStatus(e.target.value as PpapStatusType)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              {Object.entries(PPAP_STATUS_LABELS_FA).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">شماره PSW</label>
            <input value={pswNumber} onChange={e => setPswNumber(e.target.value)} placeholder="PSW-..." className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">تاریخ PSW</label>
            <input type="date" value={pswDate} onChange={e => setPswDate(e.target.value)} className="w-full h-8 px-2 font-mono border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">طرح کنترل (Control Plan)</label>
            <select value={cpStatus} onChange={e => setCpStatus(e.target.value as any)} className="w-full h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
              {Object.entries(CONTROL_PLAN_STATUS_LABELS_FA).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>

        {/* PFMEA Table */}
        <div className="space-y-2 border-t border-[var(--fiori-border-subtle)] pt-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--fiori-text-primary)]">تحلیل ریسک فرآیند (PFMEA — نسخه {pfmeaVersion})</span>
              <FioriObjectStatus
                tone={maxRpn >= 100 ? 'negative' : maxRpn >= 60 ? 'critical' : 'positive'}
                label={`بیشترین RPN: ${formatNumber(maxRpn)}`}
              />
            </div>
            <button type="button" onClick={addPfmeaRow} className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3 h-3" />
              <span>افزودن ریسک PFMEA</span>
            </button>
          </div>

          <div className="overflow-x-auto border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
            <table className="w-full text-[11px]">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-subtle)]">
                <tr>
                  <th className="py-1.5 px-2 text-right">مرحله</th>
                  <th className="py-1.5 px-2 text-right">حالت شکست</th>
                  <th className="py-1.5 px-2 text-right">علت</th>
                  <th className="py-1.5 px-1 text-center">S</th>
                  <th className="py-1.5 px-1 text-center">O</th>
                  <th className="py-1.5 px-1 text-center">D</th>
                  <th className="py-1.5 px-2 text-center">RPN</th>
                  <th className="py-1.5 px-2 text-right">اقدام پیشنهادی</th>
                  <th className="py-1.5 px-1" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {pfmeaItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-5 text-center text-[var(--fiori-text-secondary)]">
                      ردیف PFMEA ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  pfmeaItems.map(item => {
                    const rpn = item.severity * item.occurrence * item.detection;
                    return (
                      <tr key={item.id}>
                        <td className="p-1.5"><input value={item.processStep} onChange={e => updatePfmea(item.id, { processStep: e.target.value })} className="w-24 h-7 px-1.5 border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5"><input value={item.failureMode} onChange={e => updatePfmea(item.id, { failureMode: e.target.value })} className="w-36 h-7 px-1.5 border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5"><input value={item.cause} onChange={e => updatePfmea(item.id, { cause: e.target.value })} className="w-36 h-7 px-1.5 border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5 text-center"><input type="number" min={1} max={10} value={item.severity} onChange={e => updatePfmea(item.id, { severity: Number(e.target.value) })} className="w-11 h-7 text-center font-mono border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5 text-center"><input type="number" min={1} max={10} value={item.occurrence} onChange={e => updatePfmea(item.id, { occurrence: Number(e.target.value) })} className="w-11 h-7 text-center font-mono border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5 text-center"><input type="number" min={1} max={10} value={item.detection} onChange={e => updatePfmea(item.id, { detection: Number(e.target.value) })} className="w-11 h-7 text-center font-mono border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5 text-center">
                          <FioriObjectStatus tone={rpn >= 100 ? 'negative' : rpn >= 60 ? 'critical' : 'positive'} label={formatNumber(rpn)} />
                        </td>
                        <td className="p-1.5"><input value={item.recommendedAction} onChange={e => updatePfmea(item.id, { recommendedAction: e.target.value })} className="w-40 h-7 px-1.5 border border-[var(--fiori-border-input)] rounded" /></td>
                        <td className="p-1.5 text-center">
                          <button type="button" onClick={() => setPfmeaItems(prev => prev.filter(x => x.id !== item.id))} className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* 18-Element PPAP Checklist */}
        <div className="space-y-2 border-t border-[var(--fiori-border-subtle)] pt-3">
          <div className="font-semibold text-[var(--fiori-text-primary)]">چک‌لیست ۱۸ مدرک استاندارد PPAP</div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {checklist.map(el => (
              <div key={el.elementNumber} className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-2 flex items-center justify-between gap-2">
                <span className="text-[11px] truncate">
                  <strong className="font-mono">{el.elementNumber}.</strong> {el.titleFa}
                </span>
                <select
                  value={el.status}
                  onChange={e =>
                    setChecklist(prev =>
                      prev.map(x => (x.elementNumber === el.elementNumber ? { ...x, status: e.target.value as any } : x)),
                    )
                  }
                  className="h-7 px-1.5 text-[11px] border border-[var(--fiori-border-input)] rounded shrink-0"
                >
                  <option value="NOT_STARTED">شروع‌نشده</option>
                  <option value="IN_PROGRESS">در حال تهیه</option>
                  <option value="READY">آماده</option>
                  <option value="NA">عدم کاربرد</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
