import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Sparkles,
  Mic,
  MicOff,
  Send,
  Bot,
  CheckCircle2,
  AlertCircle,
  Cpu,
  ArrowRight,
  FileCheck,
  Package,
  RefreshCw,
  AlertTriangle,
  Compass,
  BookmarkPlus,
  BookmarkCheck,
  Archive,
} from 'lucide-react';
import { AiSettings, AiActionPayload } from '../types/ai';
import { Part, SapcoCoilReceipt } from '../types/inventory';
import { TabKey } from './Sidebar';
import { formatNumber, toPersianDigits } from '../utils/formatters';
import { loadQcHoldMap, loadVipPartsMap, isPartVip } from '../utils/qcHoldStore';
import { ActivityTrackEntry, formatActivityHeadline } from '../utils/activityTrackBridge';
import { useErpRouter } from '../context/RouterContext';
import { saveAiAnalysisItem } from '../utils/aiAnalysisArchiveStore';

interface AiAssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  currentPageTab?: TabKey;
  coils?: SapcoCoilReceipt[];
  summary?: any;
  activeActivity?: ActivityTrackEntry | null;
  onExecuteAction: (action: AiActionPayload) => void;
}

const DEFAULT_SETTINGS: AiSettings = {
  provider: 'GEMINI',
  geminiModel: 'gemini-4-hydrogen',
};

export const AiAssistantModal: React.FC<AiAssistantModalProps> = ({
  isOpen,
  onClose,
  parts,
  currentPageTab = 'dashboard',
  coils = [],
  activeActivity = null,
  onExecuteAction,
}) => {
  const router = useErpRouter();
  const [prompt, setPrompt] = useState('');
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastResult, setLastResult] = useState<AiActionPayload | null>(null);
  const [savedCommandArchiveId, setSavedCommandArchiveId] = useState<string | null>(null);
  const [savedCopilotArchiveId, setSavedCopilotArchiveId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotAnalysis, setCopilotAnalysis] = useState<string | null>(null);
  const [copilotLiveFacts, setCopilotLiveFacts] = useState<string[]>([]);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const [mrpSnapshot, setMrpSnapshot] = useState<any>(null);
  const [qcHoldMap, setQcHoldMap] = useState<Record<string, any>>(() => loadQcHoldMap());
  const [vipMap, setVipMap] = useState<Record<string, boolean>>(() => loadVipPartsMap());

  useEffect(() => {
    if (!isOpen) return;
    setQcHoldMap(loadQcHoldMap());
    setVipMap(loadVipPartsMap());
    setCopilotAnalysis(null);
    setCopilotError(null);
    setCopilotLiveFacts([]);
    fetch('/api/mrp/run')
      .then(r => r.json())
      .then(json => {
        if (json.success) setMrpSnapshot(json.data);
      })
      .catch(() => {});
  }, [isOpen, activeActivity?.id]);

  const handleAnalyzeActiveBottleneck = async (customQuestion?: string) => {
    if (!activeActivity) return;
    setCopilotLoading(true);
    setCopilotError(null);
    setCopilotAnalysis(null);
    try {
      const res = await fetch('/api/ai/copilot-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activity: activeActivity,
          question: customQuestion || prompt.trim() || activeActivity.copilotHint?.suggestedPrompt,
        }),
      });
      const json = await res.json();
      if (Array.isArray(json.liveFacts)) {
        setCopilotLiveFacts(json.liveFacts);
      } else if (Array.isArray(json.data?.liveFacts)) {
        setCopilotLiveFacts(json.data.liveFacts);
      }
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت تحلیل هوشمند گلوگاه');
      }
      setCopilotAnalysis(json.data?.analysis || '');
      setSavedCopilotArchiveId(null);
    } catch (err: any) {
      setCopilotError(err?.message || 'خطا در ارتباط با سرویس تحلیل هوشمند');
    } finally {
      setCopilotLoading(false);
    }
  };

  const [settings] = useState<AiSettings>(DEFAULT_SETTINGS);

  // Voice speech-to-text recognition
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = 'fa-IR';

      recognition.onstart = () => setIsListening(true);
      recognition.onend = () => setIsListening(false);
      recognition.onerror = () => setIsListening(false);
      recognition.onresult = (event: any) => {
        const transcript = event.results[0][0].transcript;
        if (transcript) {
          setPrompt(prev => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      recognitionRef.current = recognition;
    }
  }, []);

  const toggleSpeechRecognition = () => {
    if (!recognitionRef.current) {
      setErrorMsg('مرورگر شما از ورودی صوتی پشتیبانی نمی‌کند یا دسترسی میکروفن داده نشده است.');
      return;
    }
    if (isListening) {
      recognitionRef.current.stop();
    } else {
      try {
        recognitionRef.current.start();
      } catch (e) {
        console.error('Speech recognition start failed', e);
      }
    }
  };

  const handleSubmitCommand = async (customPrompt?: string) => {
    const textToSend = (customPrompt || prompt).trim();
    if (!textToSend) return;

    setLoading(true);
    setErrorMsg(null);
    setLastResult(null);
    setSavedCommandArchiveId(null);
    setLastSubmittedPrompt(textToSend);

    try {
      const res = await fetch('/api/ai/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: textToSend,
          settings,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در پردازش دستور');
      }

      setLastResult(data.data);
    } catch (err: any) {
      setErrorMsg(err.message || 'خطا در ارتباط با سرور');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveCommandToArchive = () => {
    if (!lastResult) return;
    const saved = saveAiAnalysisItem({
      title:
        lastResult.matchedPartName
          ? `تحلیل ${lastResult.matchedPartName} — ${lastSubmittedPrompt.slice(0, 45)}`
          : lastSubmittedPrompt.slice(0, 72) || 'تحلیل هوشمند کارخانه',
      question: lastSubmittedPrompt,
      analysis: lastResult.analysisText || lastResult.message,
      liveFacts: lastResult.liveFacts || [],
      category: lastResult.suggestedCategory || 'تولید و برنامه‌ریزی',
      priority: lastResult.isImportant ? 'HIGH' : 'MEDIUM',
      recordCode: lastResult.moId || lastResult.docQuery || lastResult.matchedPartName || undefined,
      routeSnapshot: {
        tab: router.route.tab,
        productionViewMode: router.route.productionViewMode,
        productionModuleTab: router.route.productionModuleTab,
        inventorySubTab: router.route.inventorySubTab,
        planningSubTab: router.route.planningSubTab,
        machineSubTab: router.route.machineSubTab,
        wipSubTab: router.route.wipSubTab,
        reportSubTab: router.route.reportSubTab,
        moId: lastResult.moId ?? router.route.moId,
        docQuery: lastResult.docQuery ?? router.route.docQuery,
      },
      routeLabel: router.currentRouteLabel,
      modelUsed: lastResult.modelUsed || settings.geminiModel,
    });
    setSavedCommandArchiveId(saved.id);
  };

  const handleSaveCopilotToArchive = () => {
    if (!copilotAnalysis) return;
    const saved = saveAiAnalysisItem({
      title: activeActivity
        ? `تحلیل گلوگاه ${activeActivity.keyIdentifier}`
        : 'تحلیل گلوگاه تولید',
      question: prompt.trim() || activeActivity?.copilotHint?.suggestedPrompt || 'تحلیل هوشمند گلوگاه فعال',
      analysis: copilotAnalysis,
      liveFacts: copilotLiveFacts,
      category: 'گلوگاه و تولید',
      priority: 'HIGH',
      recordCode: activeActivity?.keyIdentifier,
      routeSnapshot: {
        tab: router.route.tab,
        productionViewMode: router.route.productionViewMode,
        productionModuleTab: router.route.productionModuleTab,
        inventorySubTab: router.route.inventorySubTab,
        planningSubTab: router.route.planningSubTab,
        machineSubTab: router.route.machineSubTab,
        wipSubTab: router.route.wipSubTab,
        reportSubTab: router.route.reportSubTab,
        moId: router.route.moId,
        docQuery: router.route.docQuery,
      },
      routeLabel: router.currentRouteLabel,
    });
    setSavedCopilotArchiveId(saved.id);
  };

  const handleOpenArchivePage = () => {
    router.navigate({
      tab: 'reports',
      reportSubTab: 'ai_analyses',
      moId: null,
      docQuery: null,
    });
    onClose();
  };

  const handleApplyAction = () => {
    if (!lastResult) return;
    onExecuteAction(lastResult);
    onClose();
  };

  const samplePrompts = [
    'صدور دستور تولید جدید (MO) برای مجموعه براکت ضدسرقت رایانه موتور با تیراژ ۱,۵۰۰ عدد',
    'پیگیری و ردیابی زنجیره دستور تولید براکت ضدسرقت در خط پرس',
    'ردیابی شماره ذوب HT-1404-ECU01 و شجره‌نامه کلاف‌های ساپکو',
    'رسید ۳,۲۰۰ کیلوگرم ورق DC01A با شماره ذوب HT-1404-ECU01 به انبار ساپکو',
    'حواله خروج ۸۰۰ کیلوگرم ورق DC01A برای سالن پرس و خط تولید',
    'بررسی کسری موجودی و اقلام زیر نقطه سفارش (آلارم کسری)',
    'انتقال به بخش ماشین‌آلات، پرس‌ها و تعمیرات PM',
  ];

  const hardShortageMaterials: any[] = (mrpSnapshot?.materialRows || []).filter(
    (m: any) => (m.hardShortage || m.hardShortageQuantity || 0) > 0
  );
  const vipPartsList = parts.filter(p => isPartVip(p.id, p.code, parts, vipMap));
  const activeQcHoldEntries = Object.values(qcHoldMap).filter((e: any) => e?.isHeld && e?.heldQty > 0);
  const quarantinedCoils = coils.filter(
    c =>
      (c.status as string) === 'QUARANTINE' ||
      qcHoldMap[c.id]?.isHeld ||
      qcHoldMap[c.coilNumber]?.isHeld
  );

  const pageContextMeta: Record<
    string,
    { badge: string; title: string; subtitle: string; quickPrompts: string[] }
  > = {
    planning: {
      badge: 'حساس به صفحه: برنامه‌ریزی و MRP',
      title: 'تحلیل زنده کسری قطعی مواد اولیه (Hard Shortages) و ظرفیت خطوط',
      subtitle:
        hardShortageMaterials.length > 0
          ? `${toPersianDigits(hardShortageMaterials.length)} قلم مواد اولیه دارای کسری قطعی (Hard Shortage) هستند.`
          : 'تمامی نیازمندی‌های ورق و اتصالات توسط موجودی آزاد (ATP) پوشش داده شده‌اند.',
      quickPrompts: [
        'لیست مواد دارای کسری قطعی در MRP و صدور رسید فوری',
        'بررسی وضعیت تامین مجموعه براکت ضدسرقت رایانه موتور در برنامه تولید',
        'انتقال به تقویم ظرفیت ماشین‌آلات جهت بررسی تداخل پرس‌ها',
      ],
    },
    inventory: {
      badge: 'حساس به صفحه: مدیریت انبار و قرنطینه (QC Hold)',
      title: 'پایش موجودی آزاد (ATP)، محموله‌های قرنطینه کیفی و اقلام کلیدی',
      subtitle: `در حال حاضر ${toPersianDigits(activeQcHoldEntries.length + quarantinedCoils.length)} محموله/کلاف در قرنطینه کیفی (QC Hold) قرار دارد.`,
      quickPrompts: [
        'بررسی کسری موجودی و اقلام زیر نقطه سفارش (آلارم کسری)',
        'رسید ۳,۲۰۰ کیلوگرم ورق DC01A با شماره ذوب HT-1404-ECU01 به انبار ساپکو',
        'حواله خروج ۸۰۰ کیلوگرم ورق DC01A برای سالن پرس و خط تولید',
      ],
    },
    dashboard: {
      badge: 'حساس به صفحه: پیشخوان کارخانه و دستورات تولید (MO)',
      title: 'خلاصه هوشمند وضعیت دستورات کار (MO)، براکت ضدسرقت و ردیابی ذوب',
      subtitle: `${toPersianDigits(vipPartsList.length)} قطعه استراتژیک در صدر پایش کارخانه قرار دارد.`,
      quickPrompts: [
        'صدور دستور تولید جدید (MO) برای مجموعه براکت ضدسرقت رایانه موتور با تیراژ ۱,۵۰۰ عدد',
        'پیگیری و ردیابی زنجیره دستور تولید براکت ضدسرقت در خط پرس',
        'ردیابی شماره ذوب HT-1404-ECU01 و شجره‌نامه کلاف‌های ساپکو',
      ],
    },
  };

  const activePageContext = pageContextMeta[currentPageTab] || {
    badge: `حساس به ماژول: ${currentPageTab.toUpperCase()}`,
    title: 'پایش هوشمند زنجیره تامین، تولید و انبار (ERP Command Assistant)',
    subtitle: `${toPersianDigits(vipPartsList.length)} قطعه کلیدی و ${toPersianDigits(hardShortageMaterials.length)} کسری قطعی مواد در MRP شناسایی شد.`,
    quickPrompts: samplePrompts.slice(0, 3),
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#333333]/40 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto" dir="rtl">
      <div className="bg-white border border-[#d9d9d9] w-full max-w-3xl rounded-md shadow-lg overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-5 py-3.5 bg-white border-b border-[#d9d9d9] text-[#333333] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded bg-[#e5f3fa] border border-[#b3ddf2] flex items-center justify-center text-[#007cc0]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-sm text-[#333333]">دستیار فرمان صوتی و متنی کارخانه (KPIMS ERP)</h3>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]">
                  {activePageContext.badge}
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#eef8f2] text-[#107e3e] border border-[#b2dfc4] flex items-center gap-1">
                  <Cpu className="w-3 h-3" />
                  متصل به داده‌های زنده ERP و Gemini
                </span>
              </div>
              <p className="text-xs text-[#666666] mt-0.5">
                تحلیل دقیق بر اساس پایگاه داده زنده کارخانه، ردیابی دستورات تولید و صدور سریع اسناد
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenArchivePage}
              className="px-2.5 py-1.5 rounded bg-[#f5f7fa] hover:bg-[#eef4ff] text-[#315fbd] border border-[#dce6f7] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>بایگانی تحلیل‌ها</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-[#666666] hover:text-[#333333] hover:bg-[#f5f5f5] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4 text-xs">
          <div className="space-y-4">
            {/* ACTIVE ACTIVITY TRACK COPILOT CONTEXT */}
            {activeActivity && (
              <div className="p-3.5 rounded-[var(--fiori-radius-md)] bg-[#ebf4ff]/70 border border-[#b3d4ff] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 text-[11px] text-[#0057d2] font-semibold">
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span>تمرکز Copilot بر آخرین آیتم ترک فعالیت‌ها</span>
                      {activeActivity.severity === 'shortage' && (
                        <span className="inline-flex items-center gap-1 text-[#cc1919]">
                          <span className="w-2 h-2 rounded-full bg-[#cc1919]" />
                          <span>{activeActivity.severityLabel || 'کسری'}</span>
                        </span>
                      )}
                      {activeActivity.severity === 'delay' && (
                        <span className="inline-flex items-center gap-1 text-[#b45309]">
                          <span className="w-2 h-2 rounded-full bg-[#d97706]" />
                          <span>{activeActivity.severityLabel || 'تأخیر / توقف'}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-[#1d2d3e] leading-snug">
                      {formatActivityHeadline(activeActivity)}
                    </div>
                    <div className="text-[10.5px] text-[#556b82]">
                      <span>{activeActivity.moduleLabel}</span>
                      {activeActivity.copilotHint?.metricSummary && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{activeActivity.copilotHint.metricSummary}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={copilotLoading}
                    onClick={() => handleAnalyzeActiveBottleneck()}
                    className="px-3 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[#0070f2] hover:bg-[#0057d2] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copilotLoading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{copilotLoading ? 'در حال تحلیل...' : 'تحلیل هوشمند همین گلوگاه'}</span>
                  </button>
                </div>

                {copilotLiveFacts.length > 0 && (
                  <div className="bg-white border border-[#d9dee3] rounded-[var(--fiori-radius-sm)] p-2.5 space-y-1 text-[11px] text-[#1d2d3e]">
                    <div className="font-semibold text-[10.5px] text-[#556b82]">
                      داده‌های زنده مرتبط از پایگاه داده ERP:
                    </div>
                    <ul className="list-disc pr-4 space-y-0.5 text-[11px]">
                      {copilotLiveFacts.map((fact, idx) => (
                        <li key={idx}>{fact}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {copilotAnalysis && (
                  <div className="bg-white border border-[#b3d4ff] rounded-[var(--fiori-radius-sm)] p-3 space-y-2.5">
                    <div className="text-xs text-[#1d2d3e] whitespace-pre-line leading-relaxed">
                      {copilotAnalysis}
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#eef1f6]">
                      <button
                        type="button"
                        onClick={handleSaveCopilotToArchive}
                        disabled={Boolean(savedCopilotArchiveId)}
                        className={`px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer border ${
                          savedCopilotArchiveId
                            ? 'bg-[#edf8f2] text-[#23845b] border-[#b7e2cd]'
                            : 'bg-[#f5f8ff] hover:bg-[#e8f0ff] text-[#315fbd] border-[#c8dbfa]'
                        }`}
                      >
                        {savedCopilotArchiveId ? (
                          <>
                            <BookmarkCheck className="w-3.5 h-3.5" />
                            <span>در بایگانی ذخیره شد</span>
                          </>
                        ) : (
                          <>
                            <BookmarkPlus className="w-3.5 h-3.5" />
                            <span>ذخیره در بایگانی تحلیل‌های مهم</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {copilotError && (
                  <div className="bg-[#ffefef] border border-[#f7baba] rounded-[var(--fiori-radius-sm)] p-2.5 text-[11px] text-[#cc1919] flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span>{copilotError}</span>
                  </div>
                )}
              </div>
            )}

            {/* CONTEXT-AWARE INTELLIGENCE PANEL */}
            <div className="p-3.5 rounded bg-[#f7f7f7] text-[#333333] border border-[#d9d9d9] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Compass className="w-4 h-4 text-[#007cc0] shrink-0" />
                  <span className="font-bold text-xs text-[#333333]">{activePageContext.title}</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-[#eef8f2] text-[#107e3e] border border-[#b2dfc4] text-[10px] font-bold">
                  اتصال زنده به ERP
                </span>
              </div>
              <p className="text-[11px] text-[#666666] leading-relaxed">
                {activePageContext.subtitle}
              </p>

              {hardShortageMaterials.length > 0 && (
                <div className="bg-white border border-[#e5b3b3] rounded p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-[#bb0000] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#bb0000]" />
                      <span>کسری‌های قطعی مواد اولیه در MRP:</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onExecuteAction({
                          actionType: 'NAVIGATE',
                          targetTab: 'planning',
                          targetSubTab: 'mrp',
                          message: 'هدایت به جدول نیازمندی‌های مواد (MRP)',
                        });
                        onClose();
                      }}
                      className="text-[#007cc0] hover:underline font-semibold cursor-pointer"
                    >
                      مشاهده در MRP ←
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {hardShortageMaterials.slice(0, 4).map((m: any) => {
                      const shortageVal = m.hardShortage || m.hardShortageQuantity || 0;
                      return (
                        <div
                          key={m.materialCode}
                          className="p-2 rounded bg-[#fdf3f3] border border-[#e5b3b3] flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="truncate">
                            <div className="font-bold text-[#333333] truncate">{m.materialName}</div>
                            <div className="text-[10px] text-[#666666] font-mono">
                              ATP: {formatNumber(m.netAvailable)} | کسری:{' '}
                              <span className="text-[#bb0000] font-bold">{formatNumber(shortageVal)}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onExecuteAction({
                                actionType: 'OPEN_RECEIPT',
                                message: `آماده‌سازی فرم رسید فوری برای جبران کسری ${m.materialName}`,
                                prefillReceipt: {
                                  partCode: m.materialCode,
                                  partName: m.materialName,
                                  quantity: shortageVal,
                                  unit: m.unitCode || 'KG',
                                  ownership: 'SAPCO_SUPPLIER_OWNED',
                                },
                              });
                              onClose();
                            }}
                            className="px-2 py-1 rounded bg-[#bb0000] hover:bg-[#990000] text-white text-[10px] font-bold shrink-0 cursor-pointer"
                          >
                            رسید فوری
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] text-[#666666] font-semibold">پیشنهادهای صفحه فعلی:</span>
                {activePageContext.quickPrompts.map((qp, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      setPrompt(qp);
                      handleSubmitCommand(qp);
                    }}
                    className="px-2 py-1 rounded bg-white hover:bg-[#e5f3fa] text-[#333333] hover:text-[#007cc0] hover:border-[#b3ddf2] text-[10px] border border-[#d9d9d9] transition-colors cursor-pointer"
                  >
                    {qp}
                  </button>
                ))}
              </div>
            </div>

            {/* Input Box with Voice */}
            <div className="relative">
              <textarea
                rows={3}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmitCommand();
                  }
                }}
                placeholder="دستور خود را بنویسید یا دکمه میکروفن را بزنید... مثلاً: «ورق روغنی DC01A با وزن ۳۲۰۰ کیلو و کویل‌پک CP-101 رسید انبار ساپکو شد»"
                className="w-full bg-white border border-[#bfbfbf] rounded p-3 pr-4 pl-24 text-[#333333] text-xs focus:outline-none focus:border-[#007cc0] transition-all resize-none leading-relaxed"
              />

              <div className="absolute left-2.5 bottom-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleSpeechRecognition}
                  title="گفتار به متن صوتی فارسی"
                  className={`p-2 rounded cursor-pointer transition-all ${
                    isListening
                      ? 'bg-[#bb0000] text-white animate-pulse'
                      : 'bg-[#f5f5f5] border border-[#d9d9d9] text-[#333333] hover:bg-[#e8e8e8]'
                  }`}
                >
                  {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>

                <button
                  type="button"
                  disabled={loading || !prompt.trim()}
                  onClick={() => handleSubmitCommand()}
                  className="sap-btn-emphasized !p-2 disabled:opacity-50"
                >
                  {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {isListening && (
              <div className="p-2.5 bg-[#fdf3f3] border border-[#e5b3b3] rounded flex items-center gap-2 text-[#bb0000]">
                <div className="w-2 h-2 rounded-full bg-[#bb0000] animate-ping" />
                <span className="font-semibold">در حال شنیدن گفتار شما به زبان فارسی... لطفاً صحبت کنید.</span>
              </div>
            )}

            {/* Sample Quick Commands */}
            <div>
              <p className="text-[11px] text-[#666666] font-semibold mb-2 flex items-center gap-1.5">
                <Bot className="w-3.5 h-3.5 text-[#007cc0]" />
                فرمان‌های نمونه کارخانه (کلیک برای اجرای فوری):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {samplePrompts.map((s, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setPrompt(s);
                      handleSubmitCommand(s);
                    }}
                    className="px-2.5 py-1.5 rounded bg-[#f7f7f7] hover:bg-[#e5f3fa] hover:text-[#007cc0] hover:border-[#b3ddf2] text-[#333333] text-[11px] border border-[#d9d9d9] transition-all text-right cursor-pointer"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {errorMsg && (
              <div className="p-3 bg-[#fdf3f3] border border-[#e5b3b3] text-[#bb0000] rounded flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {lastResult && (
              <div className="mt-4 p-4 rounded border border-[#b3ddf2] bg-[#e5f3fa]/30 space-y-3">
                <div className="flex items-center justify-between border-b border-[#b3ddf2] pb-2.5">
                  <div className="flex items-center gap-2 text-[#333333] font-bold text-xs">
                    <CheckCircle2 className="w-4 h-4 text-[#107e3e]" />
                    <span>پاسخ و تحلیل هوشمند (بر اساس پایگاه داده زنده کارخانه)</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {lastResult.matchedPartName && (
                      <span className="px-2 py-0.5 rounded bg-white border border-[#d9d9d9] text-[#243247] font-medium text-[10px]">
                        قطعه: {lastResult.matchedPartName}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-[#e5f3fa] border border-[#b3ddf2] text-[#007cc0] font-bold text-[10px]">
                      {lastResult.actionType}
                    </span>
                  </div>
                </div>

                <p className="text-[#333333] text-xs font-semibold leading-relaxed">
                  {lastResult.message}
                </p>

                {lastResult.analysisText && lastResult.analysisText.trim() !== lastResult.message.trim() && (
                  <div className="bg-white rounded p-3 border border-[#d9e4f5] text-xs text-[#243247] whitespace-pre-line leading-[1.8]">
                    {lastResult.analysisText}
                  </div>
                )}

                {Array.isArray(lastResult.liveFacts) && lastResult.liveFacts.length > 0 && (
                  <div className="bg-white rounded p-3 border border-[#d9d9d9] space-y-1 text-[11px] text-[#333333]">
                    <div className="font-bold text-[#526078]">
                      داده‌های واقعی استخراج‌شده از پایگاه داده ERP:
                    </div>
                    <ul className="list-disc pr-4 space-y-0.5 leading-relaxed">
                      {lastResult.liveFacts.map((fact, idx) => (
                        <li key={idx}>{fact}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {lastResult.prefillReceipt && (
                  <div className="bg-white rounded p-3 border border-[#d9d9d9] space-y-1.5 text-[11px]">
                    <div className="font-bold flex items-center gap-1.5 text-xs text-[#007cc0]">
                      <FileCheck className="w-3.5 h-3.5" />
                      <span>اقلام شناسایی‌شده برای فرم رسید کالا:</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1 text-[#333333]">
                      <div>
                        <span className="text-[#666666]">کالا / ورق:</span>{' '}
                        <strong className="text-[#333333]">
                          {lastResult.prefillReceipt.partName || lastResult.prefillReceipt.partCode || 'انتخابی'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">مقدار / وزن:</span>{' '}
                        <strong className="text-[#107e3e]">
                          {lastResult.prefillReceipt.quantity
                            ? `${lastResult.prefillReceipt.quantity.toLocaleString('fa-IR')} ${lastResult.prefillReceipt.unit || 'کیلوگرم'}`
                            : 'مشخص‌نشده'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">شماره کویل‌پک:</span>{' '}
                        <strong className="font-mono text-[#007cc0]">
                          {lastResult.prefillReceipt.coilPackNumber || 'ندارد'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">شماره ذوب (Heat):</span>{' '}
                        <strong className="font-mono">{lastResult.prefillReceipt.heatNumber || 'ندارد'}</strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">مالکیت:</span>{' '}
                        <strong>
                          {lastResult.prefillReceipt.ownership === 'SAPCO_SUPPLIER_OWNED'
                            ? 'امانی ساپکو'
                            : 'ملکی شرکت'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">انبار مقصد:</span>{' '}
                        <strong>انبار ورق و مواد اولیه (WH-RAW)</strong>
                      </div>
                    </div>
                  </div>
                )}

                {lastResult.prefillIssue && (
                  <div className="bg-white rounded p-3 border border-[#d9d9d9] space-y-1.5 text-[11px]">
                    <div className="font-bold flex items-center gap-1.5 text-xs text-[#e9730c]">
                      <Package className="w-3.5 h-3.5" />
                      <span>اقلام شناسایی‌شده برای فرم حواله خروج:</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1 text-[#333333]">
                      <div>
                        <span className="text-[#666666]">کالا:</span>{' '}
                        <strong className="text-[#333333]">
                          {lastResult.prefillIssue.partName || lastResult.prefillIssue.partCode || 'انتخابی'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">مقدار خروج:</span>{' '}
                        <strong className="text-[#e9730c]">
                          {lastResult.prefillIssue.quantity
                            ? `${lastResult.prefillIssue.quantity.toLocaleString('fa-IR')} ${lastResult.prefillIssue.unit || 'کیلوگرم'}`
                            : 'مشخص‌نشده'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#666666]">انبار مقصد:</span>{' '}
                        <strong>سالن پرس و خط تولید (WH-WIP-STAMP)</strong>
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleSaveCommandToArchive}
                    disabled={Boolean(savedCommandArchiveId)}
                    className={`px-3 py-1.5 rounded text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer border ${
                      savedCommandArchiveId
                        ? 'bg-[#edf8f2] text-[#23845b] border-[#b7e2cd]'
                        : 'bg-white hover:bg-[#eef4ff] text-[#315fbd] border-[#c8dbfa]'
                    }`}
                  >
                    {savedCommandArchiveId ? (
                      <>
                        <BookmarkCheck className="w-3.5 h-3.5" />
                        <span>در بایگانی تحلیل‌های مهم ذخیره شد</span>
                      </>
                    ) : (
                      <>
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        <span>ذخیره در بایگانی تحلیل‌های مهم</span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setLastResult(null)}
                      className="sap-btn-standard text-xs"
                    >
                      بستن نتیجه
                    </button>
                    {(lastResult.actionType !== 'ANALYSIS_ANSWER' || Boolean(lastResult.targetTab)) &&
                      lastResult.actionType !== 'UNKNOWN' && (
                        <button
                          type="button"
                          onClick={handleApplyAction}
                          className="sap-btn-emphasized text-xs flex items-center gap-1.5"
                        >
                          <span>
                            {lastResult.actionType === 'OPEN_TRACK_ORDER'
                              ? 'مشاهده در فهرست دستورات تولید'
                              : lastResult.actionType === 'QUERY_STOCK'
                              ? 'مشاهده در استعلام موجودی'
                              : lastResult.actionType === 'OPEN_HEAT_TRACEABILITY'
                              ? 'مشاهده در ردیابی کلاف و ذوب'
                              : lastResult.actionType === 'NAVIGATE'
                              ? 'رفتن به بخش مربوطه'
                              : 'تایید و انتقال به فرم مربوطه'}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#f7f7f7] border-t border-[#d9d9d9] flex items-center justify-between text-xs text-[#666666]">
          <div className="flex items-center gap-2">
            <span>کلید میانبر باز کردن دستیار:</span>
            <kbd className="px-2 py-0.5 rounded bg-white border border-[#bfbfbf] text-[#333333] font-mono text-[11px] font-bold">
              Ctrl + Space
            </kbd>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="sap-btn-standard text-xs"
          >
            بستن
          </button>
        </div>
      </div>
    </div>
  );
};
