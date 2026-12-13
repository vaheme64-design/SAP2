import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpLeft,
  BookmarkCheck,
  Check,
  Copy,
  FileText,
  Pencil,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useErpRouter } from '../../context/RouterContext';
import {
  AI_ARCHIVE_UPDATED_EVENT,
  AiAnalysisPriority,
  SavedAiAnalysis,
  deleteAiAnalysisItem,
  loadSavedAiAnalyses,
  updateAiAnalysisItem,
} from '../../utils/aiAnalysisArchiveStore';
import { toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { ClearFiltersButton } from '../common/ClearFiltersButton';

interface AiAnalysisArchiveViewProps {
  embedded?: boolean;
}

const PRIORITY_META: Record<
  AiAnalysisPriority,
  { label: string; textClass: string; bgClass: string; borderClass: string }
> = {
  HIGH: {
    label: 'اولویت بالا (حیاتی)',
    textClass: 'text-[#c34943]',
    bgClass: 'bg-[#fff1ef]',
    borderClass: 'border-[#f1d1ce]',
  },
  MEDIUM: {
    label: 'اولویت متوسط',
    textClass: 'text-[#a96c13]',
    bgClass: 'bg-[#fff7e9]',
    borderClass: 'border-[#efe0c2]',
  },
  NORMAL: {
    label: 'ثبت مرجع',
    textClass: 'text-[#315fbd]',
    bgClass: 'bg-[#eef4ff]',
    borderClass: 'border-[#d3e1fa]',
  },
};

export const AiAnalysisArchiveView: React.FC<AiAnalysisArchiveViewProps> = ({
  embedded = false,
}) => {
  const router = useErpRouter();
  const [items, setItems] = useState<SavedAiAnalysis[]>(() => loadSavedAiAnalyses());
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | AiAnalysisPriority>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(() => loadSavedAiAnalyses()[0]?.id || null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      const fresh = loadSavedAiAnalyses();
      setItems(fresh);
      setSelectedId(prev => (prev && fresh.some(i => i.id === prev) ? prev : fresh[0]?.id || null));
    };
    window.addEventListener(AI_ARCHIVE_UPDATED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AI_ARCHIVE_UPDATED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => {
      if (i.category) set.add(i.category);
    });
    return ['ALL', ...Array.from(set)];
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(item => {
      if (priorityFilter !== 'ALL' && item.priority !== priorityFilter) return false;
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.question.toLowerCase().includes(q) ||
        item.analysis.toLowerCase().includes(q) ||
        item.userNote.toLowerCase().includes(q) ||
        (item.recordCode || '').toLowerCase().includes(q)
      );
    });
  }, [items, search, priorityFilter, categoryFilter]);

  const selectedItem = useMemo(() => {
    if (filteredItems.length === 0) return null;
    return filteredItems.find(i => i.id === selectedId) || filteredItems[0];
  }, [filteredItems, selectedId]);

  const handleSaveNote = (id: string) => {
    const updated = updateAiAnalysisItem(id, { userNote: noteDraft.trim() });
    setItems(updated);
    setEditingNoteId(null);
  };

  const handlePriorityChange = (id: string, priority: AiAnalysisPriority) => {
    const updated = updateAiAnalysisItem(id, { priority });
    setItems(updated);
  };

  const handleDelete = (id: string) => {
    const updated = deleteAiAnalysisItem(id);
    setItems(updated);
    if (selectedId === id) {
      setSelectedId(updated[0]?.id || null);
    }
  };

  const handleCopy = async (item: SavedAiAnalysis) => {
    const text = [
      `عنوان: ${item.title}`,
      item.question ? `پرسش: ${item.question}` : '',
      `تحلیل:\n${item.analysis}`,
      item.liveFacts.length > 0 ? `داده‌های پایگاه داده:\n- ${item.liveFacts.join('\n- ')}` : '',
      item.userNote ? `یادداشت مدیریتی:\n${item.userNote}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(prev => (prev === item.id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div dir="rtl" className={embedded ? 'space-y-4' : 'p-4 space-y-4'}>
      {/* Header & Filter Bar */}
      <div className="bg-white border border-[#e7eaf0] rounded-[var(--fiori-radius-md)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#eef4ff] text-[#315fbd] flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#243247] truncate">
                بایگانی تحلیل‌های مهم هوش مصنوعی (AI Knowledge Archive)
              </h2>
              <p className="text-[11px] text-[#67758b] mt-0.5">
                نگهداری تحلیل‌های کلیدی تولید، ردیابی دستورات ساخت (MO) و کسری مواد به همراه یادداشت تصمیم‌گیری شما
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-[#526078] tabular-nums">
            <span>
              کل موارد بایگانی: <strong className="text-[#243247] font-mono">{toPersianDigits(items.length)}</strong>
            </span>
            <span className="text-[#d4dce7]">|</span>
            <span>
              اولویت بالا:{' '}
              <strong className="text-[#c34943] font-mono">
                {toPersianDigits(items.filter(i => i.priority === 'HIGH').length)}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#eef1f6]">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-[#8a95a6] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="جستجو در عنوان، پرسش، متن تحلیل، کد دستور یا یادداشت..."
              className="w-full h-8 pr-8 pl-3 rounded-lg border border-[#dce2eb] bg-[#fcfdff] text-xs text-[#243247] focus:outline-none focus:border-[#315fbd]"
            />
          </div>

          <div className="flex items-center gap-1">
            {(['ALL', 'HIGH', 'MEDIUM', 'NORMAL'] as const).map(p => (
              <button
                key={p}
                type="button"
                onClick={() => setPriorityFilter(p)}
                className={`h-8 px-2.5 rounded-lg border text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                  priorityFilter === p
                    ? 'border-[#315fbd] bg-[#eef4ff] text-[#315fbd] font-semibold'
                    : 'border-[#e7eaf0] bg-white text-[#67758b] hover:bg-[#f8f9fc]'
                }`}
              >
                {p === 'ALL' ? 'همه اولویت‌ها' : PRIORITY_META[p].label}
              </button>
            ))}
          </div>

          {categories.length > 1 && (
            <select
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="h-8 px-2.5 rounded-lg border border-[#dce2eb] bg-white text-[11px] text-[#243247] focus:outline-none focus:border-[#315fbd] cursor-pointer"
            >
              {categories.map(cat => (
                <option key={cat} value={cat}>
                  {cat === 'ALL' ? 'همه دسته‌ها' : `دسته: ${cat}`}
                </option>
              ))}
            </select>
          )}

          <ClearFiltersButton
            size="xs"
            visible={
              Boolean(search.trim()) ||
              priorityFilter !== 'ALL' ||
              categoryFilter !== 'ALL'
            }
            onClick={() => {
              setSearch('');
              setPriorityFilter('ALL');
              setCategoryFilter('ALL');
            }}
          />
        </div>
      </div>

      {/* Empty State */}
      {items.length === 0 ? (
        <div className="bg-white border border-[#e7eaf0] rounded-[var(--fiori-radius-md)] p-10 text-center space-y-2.5">
          <div className="w-11 h-11 rounded-xl bg-[#eef4ff] text-[#315fbd] mx-auto flex items-center justify-center">
            <BookmarkCheck className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-bold text-[#243247]">
            هنوز تحلیل هوشمندی در بایگانی ذخیره نشده است
          </h3>
          <p className="text-xs text-[#67758b] max-w-md mx-auto leading-relaxed">
            هر زمان از دستیار هوشمند (بالای صفحه با Ctrl + Space یا بخش هوش مصنوعی در پنل کناری) پاسخ یا تحلیل مهمی دریافت کردید، روی دکمه «ذخیره در بایگانی تحلیل‌ها» کلیک کنید تا برای مراجعه بعدی و ثبت یادداشت مدیریتی اینجا نگهداری شود.
          </p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white border border-[#e7eaf0] rounded-[var(--fiori-radius-md)] p-8 text-center text-xs text-[#67758b]">
          هیچ تحلیلی با فیلتر یا عبارت جستجوی واردشده مطابقت ندارد.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* List Column */}
          <div className="lg:col-span-5 space-y-2">
            {filteredItems.map(item => {
              const isSelected = selectedItem?.id === item.id;
              const pMeta = PRIORITY_META[item.priority];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(item.id);
                    setEditingNoteId(null);
                  }}
                  className={`w-full text-right p-3.5 rounded-[var(--fiori-radius-md)] border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#f6f9ff] border-[#315fbd]'
                      : 'bg-white border-[#e7eaf0] hover:border-[#cfd8e6]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-[#243247] leading-snug line-clamp-2">
                      {item.title}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-[6px] text-[10px] font-semibold border whitespace-nowrap shrink-0 ${pMeta.bgClass} ${pMeta.textClass} ${pMeta.borderClass}`}
                    >
                      {pMeta.label}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[11px] text-[#67758b] line-clamp-2 leading-relaxed">
                    {item.analysis}
                  </p>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#7d899c]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate">{item.category}</span>
                      {item.recordCode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[#315fbd]">{item.recordCode}</span>
                        </>
                      )}
                      {item.userNote && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#23845b] font-medium">دارای یادداشت</span>
                        </>
                      )}
                    </div>
                    <span className="tabular-nums font-mono shrink-0">
                      {formatToJalali(new Date(item.createdAt).toISOString())}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Detail Column */}
          {selectedItem && (
            <div className="lg:col-span-7 bg-white border border-[#e7eaf0] rounded-[var(--fiori-radius-md)] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#eef1f6]">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10.5px] font-semibold text-[#315fbd] bg-[#eef4ff] px-2 py-0.5 rounded">
                      {selectedItem.category}
                    </span>
                    {selectedItem.recordCode && (
                      <span className="text-[10.5px] font-mono text-[#243247] bg-[#f5f7fa] border border-[#e7eaf0] px-2 py-0.5 rounded">
                        {selectedItem.recordCode}
                      </span>
                    )}
                    <span className="text-[10.5px] text-[#7d899c] tabular-nums font-mono">
                      ذخیره در {formatToJalali(new Date(selectedItem.createdAt).toISOString())}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-[#243247] leading-snug">
                    {selectedItem.title}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selectedItem.routeSnapshot && (
                    <button
                      type="button"
                      onClick={() => router.navigate(selectedItem.routeSnapshot!)}
                      className="h-8 px-2.5 rounded-lg bg-[#315fbd] hover:bg-[#274f9f] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <span>رفتن به صفحه مرتبط</span>
                      <ArrowUpLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopy(selectedItem)}
                    className="h-8 px-2.5 rounded-lg border border-[#dce2eb] bg-white hover:bg-[#f8f9fc] text-[#43536b] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    {copiedId === selectedItem.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#23845b]" />
                        <span>کپی شد</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>کپی</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(selectedItem.id)}
                    title="حذف از بایگانی"
                    className="h-8 w-8 rounded-lg border border-[#f1d1ce] bg-[#fff5f5] hover:bg-[#ffe8e6] text-[#c34943] flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Priority Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-[#67758b] font-medium">سطح اهمیت این تحلیل:</span>
                <div className="flex items-center gap-1.5">
                  {(['HIGH', 'MEDIUM', 'NORMAL'] as AiAnalysisPriority[]).map(p => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handlePriorityChange(selectedItem.id, p)}
                      className={`px-2.5 py-1 rounded-md border text-[10.5px] cursor-pointer transition-colors ${
                        selectedItem.priority === p
                          ? `${PRIORITY_META[p].bgClass} ${PRIORITY_META[p].textClass} ${PRIORITY_META[p].borderClass} font-bold`
                          : 'border-[#e7eaf0] bg-white text-[#67758b] hover:bg-[#f8f9fc]'
                      }`}
                    >
                      {PRIORITY_META[p].label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Original Prompt */}
              {selectedItem.question && (
                <div className="p-3 rounded-lg bg-[#f8f9fc] border border-[#e7eaf0] space-y-1">
                  <div className="text-[10.5px] font-semibold text-[#67758b]">پرسش ثبت‌شده:</div>
                  <div className="text-xs text-[#243247] leading-relaxed">{selectedItem.question}</div>
                </div>
              )}

              {/* Full AI Analysis */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-[#243247] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#315fbd]" />
                  <span>متن تحلیل هوشمند:</span>
                </div>
                <div className="p-3.5 rounded-lg bg-[#fcfdff] border border-[#dce6f7] text-xs text-[#243247] whitespace-pre-line leading-[1.85]">
                  {selectedItem.analysis}
                </div>
              </div>

              {/* Grounded Live DB Facts */}
              {selectedItem.liveFacts.length > 0 && (
                <div className="p-3.5 rounded-lg bg-[#f9fafc] border border-[#e7eaf0] space-y-1.5">
                  <div className="text-[11px] font-bold text-[#43536b] flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-[#315fbd]" />
                    <span>داده‌های مستند استخراج‌شده از پایگاه داده ERP در زمان تحلیل:</span>
                  </div>
                  <ul className="list-disc pr-4 space-y-1 text-[11.5px] text-[#43536b] leading-relaxed">
                    {selectedItem.liveFacts.map((fact, idx) => (
                      <li key={idx}>{fact}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Editable Executive Note */}
              <div className="p-3.5 rounded-lg bg-[#fffdf7] border border-[#efe2ca] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-[#7d520e]">
                    یادداشت و تصمیم مدیریتی شما:
                  </span>
                  {editingNoteId !== selectedItem.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteId(selectedItem.id);
                        setNoteDraft(selectedItem.userNote || '');
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-[#315fbd] hover:underline font-medium cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{selectedItem.userNote ? 'ویرایش یادداشت' : 'افزودن یادداشت'}</span>
                    </button>
                  )}
                </div>

                {editingNoteId === selectedItem.id ? (
                  <div className="space-y-2">
                    <textarea
                      rows={3}
                      value={noteDraft}
                      onChange={e => setNoteDraft(e.target.value)}
                      placeholder="تصمیم اجرایی، پیگیری لازم یا نتیجه بررسی خود را اینجا بنویسید..."
                      className="w-full p-2.5 rounded-lg border border-[#d6c29d] bg-white text-xs text-[#243247] focus:outline-none focus:border-[#315fbd] resize-none leading-relaxed"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingNoteId(null)}
                        className="px-3 py-1.5 rounded-lg border border-[#dce2eb] bg-white text-[11px] text-[#526078] cursor-pointer"
                      >
                        انصراف
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveNote(selectedItem.id)}
                        className="px-3 py-1.5 rounded-lg bg-[#315fbd] hover:bg-[#274f9f] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        ذخیره یادداشت
                      </button>
                    </div>
                  </div>
                ) : selectedItem.userNote ? (
                  <p className="text-xs text-[#3e4e65] whitespace-pre-line leading-relaxed">
                    {selectedItem.userNote}
                  </p>
                ) : (
                  <p className="text-[11px] text-[#8a7554]">
                    هنوز یادداشتی ثبت نشده است. برای ثبت تصمیم یا پیگیری بعدی روی «افزودن یادداشت» کلیک کنید.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
