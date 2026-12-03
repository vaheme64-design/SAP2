import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, X, Check, Plus } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
  badgeColor?: string;
  meta?: any;
}

interface SearchableSelectProps {
  options: SearchableOption[];
  value: string;
  onChange: (value: string, option?: SearchableOption) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  className?: string;
  disabled?: boolean;
  onAddNew?: () => void;
  addNewText?: string;
  allowClear?: boolean;
  required?: boolean;
  maxRenderedOptions?: number;
}

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  options,
  value,
  onChange,
  placeholder = 'انتخاب کنید...',
  searchPlaceholder = 'جستجو در فهرست...',
  className = '',
  disabled = false,
  onAddNew,
  addNewText = '+ افزودن مورد جدید',
  allowClear = false,
  required = false,
  maxRenderedOptions = 120,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const normalizeSearch = (raw: string) =>
    raw
      .replace(/[۰-۹]/g, ch => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
      .replace(/[٠-٩]/g, ch => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .toLowerCase()
      .trim();

  const selectedOption = options.find(o => o.value === value);

  const filteredOptions = options.filter(opt => {
    if (!searchTerm.trim()) return true;
    const term = normalizeSearch(searchTerm);
    const matchLabel = normalizeSearch(opt.label).includes(term);
    const matchSublabel = opt.sublabel ? normalizeSearch(opt.sublabel).includes(term) : false;
    const matchValue = normalizeSearch(opt.value).includes(term);
    const matchBadge = opt.badge ? normalizeSearch(opt.badge).includes(term) : false;
    return matchLabel || matchSublabel || matchValue || matchBadge;
  });
  const renderedOptions = filteredOptions.slice(0, maxRenderedOptions);

  const updatePosition = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const panelWidth = Math.min(Math.max(rect.width, 280), viewportW - 16);
    const estimatedHeight = 310;
    const spaceBelow = viewportH - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;

    // Align right edge with trigger in RTL while keeping panel within viewport
    let left = rect.right - panelWidth;
    if (left < 8) left = Math.max(8, rect.left);
    if (left + panelWidth > viewportW - 8) {
      left = Math.max(8, viewportW - panelWidth - 8);
    }

    setDropdownStyle({
      position: 'fixed',
      left,
      width: panelWidth,
      zIndex: 9999,
      ...(openUpward
        ? { bottom: Math.max(8, viewportH - rect.top + 4) }
        : { top: Math.min(viewportH - 80, rect.bottom + 4) }),
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const handleScrollOrResize = () => updatePosition();
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const inContainer = containerRef.current?.contains(target);
      const inDropdown = dropdownRef.current?.contains(target);
      if (!inContainer && !inDropdown) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 30);
      setHighlightedIndex(0);
    }
  }, [isOpen]);

  const handleSelect = (opt: SearchableOption) => {
    onChange(opt.value, opt);
    setIsOpen(false);
    setSearchTerm('');
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange('');
    setSearchTerm('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev < renderedOptions.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev > 0 ? prev - 1 : Math.max(0, renderedOptions.length - 1)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (renderedOptions[highlightedIndex]) {
        handleSelect(renderedOptions[highlightedIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      setSearchTerm('');
    }
  };

  const dropdownContent =
    isOpen && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={dropdownRef}
            dir="rtl"
            style={dropdownStyle}
            className="bg-white border border-[#d9d9d9] rounded-md shadow-2xl overflow-hidden text-right font-sans"
          >
            {/* Live Search Input */}
            <div className="p-2 border-b border-[#e8e8e8] bg-[#f7f7f7]">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 absolute right-2.5 text-[#666666] pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchTerm}
                  onChange={e => {
                    setSearchTerm(e.target.value);
                    setHighlightedIndex(0);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={searchPlaceholder}
                  className="w-full pl-7 pr-8 py-1.5 bg-white border border-[#bfbfbf] rounded text-xs text-[#333333] focus:outline-none focus:border-[#007cc0] placeholder:text-[#888888] font-sans"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute left-2.5 text-[#666666] hover:text-[#333333]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Options List */}
            <div className="max-h-60 overflow-y-auto divide-y divide-[#e8e8e8] p-1">
              {renderedOptions.length === 0 ? (
                <div className="py-6 text-center text-xs text-[#666666]">
                  موردی با عنوان «{searchTerm}» یافت نشد
                </div>
              ) : (
                <>
                  {renderedOptions.map((opt, idx) => {
                    const isSelected = opt.value === value;
                    const isHighlighted = idx === highlightedIndex;

                    return (
                      <div
                        key={`${opt.value}-${idx}`}
                        onClick={() => handleSelect(opt)}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded text-xs cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[#e5f3fa] text-[#007cc0] font-bold'
                            : isHighlighted
                            ? 'bg-[#f7f7f7] text-[#333333]'
                            : 'text-[#333333] hover:bg-[#f7f7f7]'
                        }`}
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="truncate">{opt.label}</span>
                            {opt.badge && (
                              <span
                                className={`text-[10px] px-1.5 py-0.2 rounded font-medium shrink-0 ${
                                  opt.badgeColor || 'bg-[#f0f0f0] text-[#333333]'
                                }`}
                              >
                                {opt.badge}
                              </span>
                            )}
                          </div>
                          {opt.sublabel && (
                            <div className="text-[11px] text-[#666666] font-mono mt-0.5 truncate">
                              {opt.sublabel}
                            </div>
                          )}
                        </div>

                        {isSelected && <Check className="w-4 h-4 text-[#007cc0] shrink-0" />}
                      </div>
                    );
                  })}
                  {filteredOptions.length > renderedOptions.length && (
                    <div className="px-3 py-1.5 text-[10px] text-[#666666] bg-[#f7f7f7] text-center">
                      نمایش {renderedOptions.length} مورد اول از {filteredOptions.length} نتیجه — برای دقت بیشتر جستجو کنید
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Quick Add Action Button (if provided) */}
            {onAddNew && (
              <div className="p-1.5 bg-[#f7f7f7] border-t border-[#e8e8e8]">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onAddNew();
                  }}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#107e3e] bg-[#eef8f2] hover:bg-[#ddf1e4] border border-[#b5e0c6] rounded transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{addNewText}</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(!isOpen)}
        onKeyDown={handleKeyDown}
        className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 bg-white hover:bg-[#f7f7f7] border rounded text-xs transition-colors cursor-pointer text-right ${
          isOpen ? 'border-[#007cc0] ring-1 ring-[#007cc0]/30' : 'border-[#bfbfbf]'
        } ${disabled ? 'opacity-50 cursor-not-allowed bg-[#f0f0f0]' : ''}`}
      >
        <div className="flex-1 min-w-0 truncate">
          {selectedOption ? (
            <div className="flex items-center gap-1.5 truncate">
              <span className="font-semibold text-[#333333] truncate">{selectedOption.label}</span>
              {selectedOption.sublabel && (
                <span className="text-[11px] text-[#666666] font-mono truncate">
                  ({selectedOption.sublabel})
                </span>
              )}
              {selectedOption.badge && (
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded font-medium shrink-0 ${
                    selectedOption.badgeColor || 'bg-[#fff5eb] text-[#e9730c] border border-[#f5d0a9]'
                  }`}
                >
                  {selectedOption.badge}
                </span>
              )}
            </div>
          ) : (
            <span className="text-[#888888] font-normal">{placeholder}</span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 text-[#666666]">
          {allowClear && selectedOption && (
            <span
              role="button"
              tabIndex={-1}
              onClick={handleClear}
              className="p-0.5 hover:text-[#bb0000] rounded cursor-pointer"
              title="پاک کردن"
            >
              <X className="w-3.5 h-3.5" />
            </span>
          )}
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180 text-[#007cc0]' : ''}`} />
        </div>
      </button>

      {/* Hidden input for HTML form validation if required */}
      {required && (
        <input
          tabIndex={-1}
          autoComplete="off"
          style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
          value={value}
          onChange={() => {}}
          required={required}
        />
      )}

      {dropdownContent}
    </div>
  );
};

