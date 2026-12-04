import React, { useState, useRef } from 'react';
import {
  Database,
  Download,
  Upload,
  RotateCcw,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  X,
} from 'lucide-react';
import { clearAllClientDemoAndOperationalCaches } from '../../utils/systemResetStorage';

interface SystemZeroPointModalProps {
  isOpen: boolean;
  onClose: () => void;
  userRole: string;
  onAfterSystemChange: () => Promise<void> | void;
}

export const SystemZeroPointModal: React.FC<SystemZeroPointModalProps> = ({
  isOpen,
  onClose,
  userRole,
  onAfterSystemChange,
}) => {
  const [isBusy, setIsBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [zeroMode, setZeroMode] = useState<'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO'>('OPERATIONAL_ONLY');
  const [confirmText, setConfirmText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const isAdmin = userRole === 'ADMIN';

  const handleDownloadBackup = async () => {
    setIsBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/system/backup', {
        headers: { 'x-erp-role': userRole },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت فایل پشتیبان');
      }
      const blob = new Blob([JSON.stringify(json.data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateTag = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      a.href = url;
      a.download = `KPIMS_Full_Backup_${dateTag}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatusMsg({
        type: 'success',
        text: 'فایل پشتیبان کامل سیستم (شامل اطلاعات پایه و عملیاتی) با موفقیت دانلود شد.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'خطا در دانلود فایل پشتیبان',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    setStatusMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/system/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-erp-role': userRole,
        },
        body: JSON.stringify({ backup: parsed }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در بازگردانی فایل پشتیبان');
      }
      clearAllClientDemoAndOperationalCaches();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      await onAfterSystemChange();
      setStatusMsg({
        type: 'success',
        text: json.message || 'اطلاعات با موفقیت از فایل پشتیبان بازگردانی شد.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'فایل انتخاب‌شده معتبر نیست یا در بازگردانی خطا رخ داد.',
      });
    } finally {
      setIsBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCleanResidualDemo = async () => {
    setIsBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/demo-data/clean', {
        method: 'POST',
        headers: { 'x-erp-role': userRole },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در پاکسازی داده‌های نمونه');
      }
      clearAllClientDemoAndOperationalCaches();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      await onAfterSystemChange();
      setStatusMsg({
        type: 'success',
        text: json.message || 'کلیه داده‌های نمونه و حافظه موقت مرورگر پاکسازی شدند.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'خطا در پاکسازی داده‌های نمونه',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleExecuteZeroPoint = async () => {
    if (confirmText.trim() !== 'ZERO') {
      setStatusMsg({
        type: 'error',
        text: 'برای تایید عملیات بازگشت به نقطه صفر، لطفاً عبارت ZERO را در کادر تایید وارد نمایید.',
      });
      return;
    }
    setIsBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/system/zero-point-reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-erp-role': userRole,
        },
        body: JSON.stringify({ mode: zeroMode }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اجرای نقطه صفر');
      }
      clearAllClientDemoAndOperationalCaches();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      await onAfterSystemChange();
      setConfirmText('');
      setStatusMsg({
        type: 'success',
        text: json.message || 'سیستم با موفقیت به نقطه صفر بازنشانی شد.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'خطا در اجرای بازگشت به نقطه صفر',
      });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1d2d3e]/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      dir="rtl"
    >
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-2xl w-full max-w-2xl overflow-hidden text-right text-xs">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#354a5f] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-[#91c8f6]" />
            <div>
              <h2 className="font-bold text-sm">
                مدیریت پشتیبان‌گیری، بازگردانی و نقطه صفر نرم‌افزار (Zero-Point & Backup)
              </h2>
              <p className="text-[11px] text-white/75">
                مخصوص سطح دسترسی مدیر ارشد سیستم (ADMIN) — حفاظت کامل از اطلاعات واقعی کارخانه
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-white/10 text-white/80 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {!isAdmin && (
            <div className="p-3.5 rounded border border-[var(--fiori-negative-border)] bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 shrink-0" />
              <span>
                این بخش صرفاً برای نقش <strong>مدیر ارشد سیستم (ADMIN)</strong> فعال است. نقش فعلی شما ({userRole}) مجوز تغییر نقطه صفر یا بازگردانی بکاپ را ندارد.
              </span>
            </div>
          )}

          {statusMsg && (
            <div
              className={`p-3 rounded border flex items-center gap-2 font-semibold ${
                statusMsg.type === 'success'
                  ? 'bg-[var(--fiori-positive-bg)] border-[var(--fiori-positive-border)] text-[var(--fiori-positive)]'
                  : 'bg-[var(--fiori-negative-bg)] border-[var(--fiori-negative-border)] text-[var(--fiori-negative)]'
              }`}
            >
              {statusMsg.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{statusMsg.text}</span>
            </div>
          )}

          {/* Section 1: Backup & Restore */}
          <div className="p-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-[13px] text-[var(--fiori-text-primary)]">
                  ۱. پشتیبان‌گیری کامل و بازگردانی اطلاعات (Full JSON Backup & Restore)
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                  قبل از هرگونه تغییر عمده، یک فایل پشتیبان کامل از قطعات، ماشین‌آلات، قالب‌ها، مسیرهای تولید و اسناد انبار دانلود کنید.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={!isAdmin || isBusy}
                onClick={handleDownloadBackup}
                className="sap-btn-emphasized px-4 py-2 flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>دانلود فایل پشتیبان کامل سیستم (.JSON)</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleRestoreFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={!isAdmin || isBusy}
                onClick={() => fileInputRef.current?.click()}
                className="sap-btn-standard px-4 py-2 flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4 text-[var(--fiori-brand)]" />
                <span>انتخاب و بازگردانی از فایل پشتیبان...</span>
              </button>
            </div>
          </div>

          {/* Section 2: Clean Residual Demo Data while keeping all user data */}
          <div className="p-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)]/30 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-[13px] text-[var(--fiori-text-primary)]">
                  ۲. پاکسازی هوشمند بقایای داده‌های نمونه و حافظه موقت (حفظ ۱۰۰٪ اطلاعات شما)
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                  حذف قالب‌های نمونه ECU، ماشین‌آلات نمونه بدون استفاده، درخواست‌های خرید آزمایشی و پاکسازی حافظه مرورگر بدون دست‌زدن به قطعات و دستورات کار واقعی شما.
                </p>
              </div>
              <button
                type="button"
                disabled={!isAdmin || isBusy}
                onClick={handleCleanResidualDemo}
                className="sap-btn-standard px-3.5 py-2 font-semibold text-[var(--fiori-brand)] border-[var(--fiori-brand)] flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                <span>پاکسازی داده‌های نمونه</span>
              </button>
            </div>
          </div>

          {/* Section 3: Zero-Point Reset */}
          <div className="p-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-negative-border)] bg-[var(--fiori-negative-bg)]/25 space-y-3">
            <div className="flex items-center gap-2 text-[var(--fiori-negative)]">
              <RotateCcw className="w-4 h-4 shrink-0" />
              <h3 className="font-bold text-[13px]">
                ۳. بازگشت نرم‌افزار به نقطه صفر (System Zero-Point Reset)
              </h3>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
              توجه: قبل از اجرای نقطه صفر، سیستم به صورت خودکار یک نسخه پشتیبان در پوشه سرور (<code className="font-mono">data/backups</code>) ذخیره می‌کند. نوع نقطه صفر را انتخاب کنید:
            </p>

            <div className="space-y-2">
              <label
                className={`flex items-start gap-2.5 p-3 rounded border cursor-pointer transition ${
                  zeroMode === 'OPERATIONAL_ONLY'
                    ? 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-brand)]'
                    : 'bg-[var(--fiori-bg-surface)]/60 border-[var(--fiori-border-default)]'
                }`}
              >
                <input
                  type="radio"
                  name="zeroMode"
                  checked={zeroMode === 'OPERATIONAL_ONLY'}
                  onChange={() => setZeroMode('OPERATIONAL_ONLY')}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-[var(--fiori-text-primary)]">
                    حالت اول (پیشنهادی): صفر کردن داده‌های عملیاتی با حفظ اطلاعات پایه واقعی شما
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                    حذف کامل تمام دستورات کار (MO)، موجودی‌های پای خط (WIP)، برنامه‌های تولید، اسناد و تراکنش‌های انبار و توقفات؛ اما قطعات، ماشین‌آلات، قالب‌ها و مسیرهای مهندسی که خودتان تعریف کرده‌اید دست‌نخورده باقی می‌مانند.
                  </div>
                </div>
              </label>

              <label
                className={`flex items-start gap-2.5 p-3 rounded border cursor-pointer transition ${
                  zeroMode === 'FULL_FACTORY_ZERO'
                    ? 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-negative)]'
                    : 'bg-[var(--fiori-bg-surface)]/60 border-[var(--fiori-border-default)]'
                }`}
              >
                <input
                  type="radio"
                  name="zeroMode"
                  checked={zeroMode === 'FULL_FACTORY_ZERO'}
                  onChange={() => setZeroMode('FULL_FACTORY_ZERO')}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-[var(--fiori-negative)]">
                    حالت دوم: نقطه صفر کامل کارخانه — روز اول (پاکسازی ۱۰۰٪ عملیاتی + اطلاعات پایه)
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                    حذف کامل تمامی اطلاعات عملیاتی و تمامی اطلاعات پایه (قطعات، ماشین‌آلات، قالب‌ها، BOM، مسیرهای تولید و قراردادها) برای شروع از صفر مطلق.
                  </div>
                </div>
              </label>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--fiori-negative-border)]">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                  جهت تایید عبارت <code className="font-mono font-bold text-[var(--fiori-negative)]">ZERO</code> را وارد کنید:
                </span>
                <input
                  type="text"
                  dir="ltr"
                  value={confirmText}
                  onChange={e => setConfirmText(e.target.value)}
                  placeholder="ZERO"
                  className="fiori-input w-24 px-2.5 py-1 font-mono font-bold text-center"
                />
              </div>

              <button
                type="button"
                disabled={!isAdmin || isBusy || confirmText.trim() !== 'ZERO'}
                onClick={handleExecuteZeroPoint}
                className="px-4 py-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-negative)] text-white font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>اجرای بازگشت به نقطه صفر</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[var(--fiori-bg-subtle)] border-t border-[var(--fiori-border-default)] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="sap-btn-standard px-5 py-1.5 cursor-pointer"
          >
            بستن پنجره
          </button>
        </div>
      </div>
    </div>
  );
};
