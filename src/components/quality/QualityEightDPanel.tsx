import React, { useCallback, useEffect, useState } from 'react';
import {
  FileCheck2,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import type { NonconformanceRecord } from '../../types/quality';
import {
  EIGHT_D_STATUS_LABELS_FA,
  type EightDStatusType,
  type QualityEightDReportDto,
} from '../../types/qualityIatf';
import { toPersianDigits } from '../../utils/formatters';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

interface QualityEightDPanelProps {
  ncrs: NonconformanceRecord[];
  actorName: string;
}

export const QualityEightDPanel: React.FC<QualityEightDPanelProps> = ({ ncrs, actorName }) => {
  const [reports, setReports] = useState<QualityEightDReportDto[]>([]);
  const [selected, setSelected] = useState<QualityEightDReportDto | null>(null);
  const [draft, setDraft] = useState<QualityEightDReportDto | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newNcrId, setNewNcrId] = useState('');
  const [printOpen, setPrintOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/quality-iatf/eight-d');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در دریافت گزارش‌های 8D');
      const list: QualityEightDReportDto[] = Array.isArray(json.data) ? json.data : [];
      setReports(list);
      if (list.length > 0 && !selected) {
        setSelected(list[0]);
        setDraft(list[0]);
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در بارگذاری گزارش‌های 8D' });
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNcrId) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/quality-iatf/eight-d', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonconformanceId: newNcrId, createdBy: actorName }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ایجاد گزارش 8D ناموفق بود.');
      setCreateOpen(false);
      setSelected(json.data);
      setDraft(json.data);
      await loadReports();
      setMessage({ tone: 'success', text: `گزارش اقدام اصلاحی ${json.data.reportNumber} ایجاد شد.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ایجاد 8D' });
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/quality-iatf/eight-d/${encodeURIComponent(draft.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: draft.title,
          status: draft.status,
          d1Team: draft.d1Team,
          d2ProblemDescription: draft.d2ProblemDescription,
          d3ContainmentAction: draft.d3ContainmentAction,
          d4RootCauseAnalysis: draft.d4RootCauseAnalysis,
          d4FiveWhys: draft.d4FiveWhys,
          d5PermanentCorrectiveAction: draft.d5PermanentCorrectiveAction,
          d6ImplementationValidation: draft.d6ImplementationValidation,
          d7PreventiveStandardization: draft.d7PreventiveStandardization,
          d8TeamRecognitionClosure: draft.d8TeamRecognitionClosure,
          updatedBy: actorName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'ذخیره تغییرات ناموفق بود.');
      setSelected(json.data);
      setDraft(json.data);
      await loadReports();
      setMessage({ tone: 'success', text: `گزارش ${json.data.reportNumber} با پیشرفت ${toPersianDigits(json.data.completenessPercent)}٪ ذخیره شد.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ذخیره گزارش 8D' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div dir="rtl" className="space-y-4">
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-[var(--fiori-brand)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                گزارش اقدام اصلاحی ساختاریافته 8D (متصل به NCR)
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                پوشش ۸ گام استاندارد IATF 16949 از تشکیل تیم (D1) تا استانداردسازی و بستن پرونده (D8) همراه با چاپ A4
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!newNcrId && ncrs.length > 0) setNewNcrId(ncrs[0].id);
                setCreateOpen(true);
              }}
              className="sap-btn-emphasized h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ایجاد 8D جدید از NCR</span>
            </button>
            <button type="button" onClick={loadReports} className="sap-btn-standard h-8 px-2.5 text-xs cursor-pointer" aria-label="بروزرسانی">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="p-3.5 space-y-3">
          {message && (
            <FioriMessageStrip tone={message.tone} compact onClose={() => setMessage(null)}>
              {message.text}
            </FioriMessageStrip>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            {/* List of 8D reports */}
            <div className="lg:col-span-4 space-y-1.5 max-h-[600px] overflow-y-auto">
              {reports.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--fiori-text-secondary)] border border-dashed border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
                  هنوز گزارش 8D ثبت نشده است.
                </div>
              ) : (
                reports.map(r => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setSelected(r);
                      setDraft(r);
                    }}
                    className={`w-full text-right p-2.5 rounded-[var(--fiori-radius-sm)] border cursor-pointer transition space-y-1 ${
                      selected?.id === r.id
                        ? 'border-[var(--fiori-brand)] bg-[var(--fiori-brand-bg)]/40'
                        : 'border-[var(--fiori-border-subtle)] hover:bg-[var(--fiori-bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--fiori-text-primary)]">{r.reportNumber}</span>
                      <FioriObjectStatus
                        tone={r.status === 'CLOSED' ? 'positive' : r.status === 'VERIFIED' ? 'brand' : r.status === 'IN_PROGRESS' ? 'critical' : 'negative'}
                        label={EIGHT_D_STATUS_LABELS_FA[r.status]}
                      />
                    </div>
                    <div className="text-[11px] text-[var(--fiori-text-primary)] truncate">{r.title}</div>
                    <div className="text-[10px] text-[var(--fiori-text-secondary)] flex justify-between tabular-nums">
                      <span>NCR: {r.ncrNumber}</span>
                      <span>تکمیل: {toPersianDigits(r.completenessPercent)}٪</span>
                    </div>
                  </button>
                ))
              )}
            </div>

            {/* 8-Step Editor */}
            <div className="lg:col-span-8">
              {!draft ? (
                <div className="py-12 text-center text-xs text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)]">
                  یک گزارش 8D را از فهرست سمت راست انتخاب کنید یا گزارش جدیدی ایجاد نمایید.
                </div>
              ) : (
                <div className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-3.5 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fiori-border-subtle)] pb-2.5">
                    <div>
                      <div className="font-mono font-semibold text-sm text-[var(--fiori-text-primary)]">{draft.reportNumber}</div>
                      <div className="text-[11px] text-[var(--fiori-text-secondary)]">مرجع عدم انطباق: {draft.ncrNumber} · پیشرفت: {toPersianDigits(draft.completenessPercent)}٪</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={draft.status}
                        onChange={e => setDraft({ ...draft, status: e.target.value as EightDStatusType })}
                        className="h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                      >
                        {Object.entries(EIGHT_D_STATUS_LABELS_FA).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                      <button type="button" onClick={() => setPrintOpen(true)} className="sap-btn-standard h-8 px-2.5 inline-flex items-center gap-1 cursor-pointer">
                        <Printer className="w-3.5 h-3.5" />
                        <span>چاپ A4</span>
                      </button>
                      <button type="button" disabled={saving} onClick={handleSave} className="sap-btn-emphasized h-8 px-3 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50">
                        <Save className="w-3.5 h-3.5" />
                        <span>{saving ? 'در حال ذخیره...' : 'ذخیره 8D'}</span>
                      </button>
                    </div>
                  </div>

                  {/* D1 Team */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">D1 — تشکیل تیم حل مسئله</span>
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, d1Team: [...draft.d1Team, { name: '', role: '', department: '' }] })}
                        className="sap-btn-standard px-2 py-0.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>افزودن عضو</span>
                      </button>
                    </div>
                    {draft.d1Team.map((m, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1.5">
                        <input placeholder="نام عضو" value={m.name} onChange={e => setDraft({ ...draft, d1Team: draft.d1Team.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)) })} className="col-span-4 h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
                        <input placeholder="نقش" value={m.role} onChange={e => setDraft({ ...draft, d1Team: draft.d1Team.map((r, i) => (i === idx ? { ...r, role: e.target.value } : r)) })} className="col-span-4 h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
                        <input placeholder="واحد" value={m.department} onChange={e => setDraft({ ...draft, d1Team: draft.d1Team.map((r, i) => (i === idx ? { ...r, department: e.target.value } : r)) })} className="col-span-3 h-8 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]" />
                        <button type="button" onClick={() => setDraft({ ...draft, d1Team: draft.d1Team.filter((_, i) => i !== idx) })} className="col-span-1 flex items-center justify-center text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* D2-D8 Text Steps */}
                  {[
                    { key: 'd2ProblemDescription', label: 'D2 — تعریف دقیق مسئله (5W2H)' },
                    { key: 'd3ContainmentAction', label: 'D3 — اقدام مهاری موقت (Containment)' },
                    { key: 'd4RootCauseAnalysis', label: 'D4 — تحلیل علت ریشه‌ای (Root Cause)' },
                    { key: 'd5PermanentCorrectiveAction', label: 'D5 — انتخاب اقدام اصلاحی دائمی (PCA)' },
                    { key: 'd6ImplementationValidation', label: 'D6 — اجرا و صحه‌گذاری اثربخشی اقدام اصلاحی' },
                    { key: 'd7PreventiveStandardization', label: 'D7 — پیشگیری از تکرار و استانداردسازی (PFMEA / Control Plan)' },
                    { key: 'd8TeamRecognitionClosure', label: 'D8 — تقدیر از تیم و بستن رسمی گزارش' },
                  ].map(step => (
                    <div key={step.key}>
                      <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">{step.label}</label>
                      <textarea
                        rows={2}
                        value={(draft as any)[step.key] || ''}
                        onChange={e => setDraft({ ...draft, [step.key]: e.target.value })}
                        className="w-full p-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Create 8D from NCR Dialog */}
      <FioriDialog
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="ایجاد گزارش اقدام اصلاحی 8D از روی عدم انطباق (NCR)"
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              انصراف
            </button>
            <button type="submit" form="create-8d-form" disabled={saving || !newNcrId} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              ایجاد گزارش
            </button>
          </>
        }
      >
        <form id="create-8d-form" onSubmit={handleCreate} className="space-y-3 text-xs">
          <label className="block text-[11px] text-[var(--fiori-text-secondary)]">گزارش عدم انطباق (NCR) مرجع *</label>
          <select required value={newNcrId} onChange={e => setNewNcrId(e.target.value)} className="w-full h-9 px-2 border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
            <option value="">انتخاب NCR...</option>
            {ncrs.map(n => (
              <option key={n.id} value={n.id}>
                {n.ncrNumber} — {n.title}
              </option>
            ))}
          </select>
        </form>
      </FioriDialog>

      {/* A4 Printable View Dialog */}
      <FioriDialog
        isOpen={printOpen && Boolean(draft)}
        onClose={() => setPrintOpen(false)}
        title={`پیش‌نمایش چاپ A4 گزارش ${draft?.reportNumber || ''}`}
        size="xl"
        footer={
          <>
            <button type="button" onClick={() => setPrintOpen(false)} className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer">
              بستن
            </button>
            <button type="button" onClick={() => window.print()} className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer">
              <Printer className="w-3.5 h-3.5" />
              <span>چاپ A4</span>
            </button>
          </>
        }
      >
        {draft && (
          <div dir="rtl" className="bg-white text-black p-5 border border-gray-300 space-y-3 text-xs leading-relaxed">
            <div className="flex justify-between items-start border-b-2 border-black pb-2">
              <div>
                <h2 className="text-base font-bold">گزارش اقدام اصلاحی 8D (مطابق استاندارد IATF 16949)</h2>
                <div>عنوان: {draft.title}</div>
              </div>
              <div className="text-left font-mono text-[11px]">
                <div>شماره گزارش: {draft.reportNumber}</div>
                <div>مرجع NCR: {draft.ncrNumber}</div>
                <div>وضعیت: {EIGHT_D_STATUS_LABELS_FA[draft.status]}</div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2">
              <div><strong>D1 (تیم حل مسئله):</strong> {draft.d1Team.map(m => `${m.name} (${m.role})`).join('، ') || '—'}</div>
              <div><strong>D2 (تعریف مسئله):</strong> {draft.d2ProblemDescription || '—'}</div>
              <div><strong>D3 (اقدام مهاری):</strong> {draft.d3ContainmentAction || '—'}</div>
              <div><strong>D4 (علت ریشه‌ای):</strong> {draft.d4RootCauseAnalysis || '—'}</div>
              <div><strong>D5 (اقدام اصلاحی دائمی):</strong> {draft.d5PermanentCorrectiveAction || '—'}</div>
              <div><strong>D6 (اجرا و صحه‌گذاری):</strong> {draft.d6ImplementationValidation || '—'}</div>
              <div><strong>D7 (پیشگیری و استانداردسازی):</strong> {draft.d7PreventiveStandardization || '—'}</div>
              <div><strong>D8 (جمع‌بندی و بستن):</strong> {draft.d8TeamRecognitionClosure || '—'}</div>
            </div>
          </div>
        )}
      </FioriDialog>
    </div>
  );
};
