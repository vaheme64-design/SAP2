import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Bookmark,
  Check,
  ChevronRight,
  ChevronLeft,
  ChevronsRight,
  ChevronsLeft,
  Columns3,
  Download,
  Edit3,
  Loader2,
  RefreshCw,
  Rows3,
  Save,
  Trash2,
} from 'lucide-react';
import { toPersianDigits } from '../../../utils/formatters';
import { FioriMessageStrip } from './FioriMessageStrip';
import { useDelayedLoading } from '../../../hooks/useFocusTrap';
import {
  TableDensity,
  TableViewPreferences,
  exportVisibleTableCsv,
  loadTableViewPrefs,
  saveTableViewPrefs,
} from '../../../utils/tableViewPrefs';

export interface FioriTableEditableConfig<T> {
  type?: 'text' | 'number';
  getValue: (row: T) => string | number;
  validate?: (value: string, row: T) => string | null;
  onCommit: (row: T, value: string) => Promise<void> | void;
  placeholder?: string;
}

export interface FioriTableColumn<T> {
  key: string;
  header: React.ReactNode;
  headerLabel?: string;
  align?: 'right' | 'center' | 'left';
  width?: string;
  sortable?: boolean;
  sortValue?: (row: T) => string | number;
  exportValue?: (row: T) => string | number;
  isMono?: boolean;
  isLtrCode?: boolean;
  nowrap?: boolean;
  hideBelow?: 'sm' | 'md' | 'lg';
  headerClassName?: string;
  cellClassName?: string | ((row: T, index: number) => string);
  editable?: FioriTableEditableConfig<T>;
  render: (row: T, index: number) => React.ReactNode;
}

export interface FioriTablePagination {
  currentPage: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  pageSizeOptions?: number[];
  onPageSizeChange?: (size: number) => void;
}

export interface FioriDataTableProps<T> {
  columns: FioriTableColumn<T>[];
  data: T[];
  rowKey: (row: T, index: number) => string;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T, index: number) => string;
  expandedRowKeys?: Record<string, boolean>;
  renderExpandedRow?: (row: T, index: number) => React.ReactNode;
  loading?: boolean;
  loadingRows?: number;
  error?: string | null;
  errorCode?: string;
  onRetry?: () => void;
  emptyState?: React.ReactNode;
  toolbar?: React.ReactNode;
  sortKey?: string;
  sortDirection?: 'asc' | 'desc';
  onSortChange?: (key: string, direction: 'asc' | 'desc') => void;
  defaultSortKey?: string;
  defaultSortDirection?: 'asc' | 'desc';
  pagination?: FioriTablePagination;
  /** Automatically paginate large tables client-side when external pagination is not provided */
  autoPaginate?: boolean;
  defaultPageSize?: number;
  pageSizeOptions?: number[];
  maxHeight?: string;
  stickyHeader?: boolean;
  compact?: boolean;
  bordered?: boolean;
  tableFooter?: React.ReactNode;
  className?: string;
  /** UX-04: Persistent table view key for per-user saved views, column visibility, density & visible-column export */
  viewId?: string;
  exportFileName?: string;
  enableViewControls?: boolean;
}

const ALIGN_CLS: Record<'right' | 'center' | 'left', string> = {
  right: 'text-right',
  center: 'text-center',
  left: 'text-left',
};

const HIDE_BELOW_CLS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
};

const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 250];

function extractHeaderText(col: FioriTableColumn<any>): string {
  if (col.headerLabel) return col.headerLabel;
  if (typeof col.header === 'string' || typeof col.header === 'number') {
    return String(col.header);
  }
  return col.key;
}

export function FioriDataTable<T>({
  columns,
  data,
  rowKey,
  onRowClick,
  rowClassName,
  expandedRowKeys,
  renderExpandedRow,
  loading = false,
  loadingRows = 5,
  error = null,
  errorCode,
  onRetry,
  emptyState,
  toolbar,
  sortKey: controlledSortKey,
  sortDirection: controlledSortDirection,
  onSortChange,
  defaultSortKey,
  defaultSortDirection = 'desc',
  pagination,
  autoPaginate = true,
  defaultPageSize = 25,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  maxHeight,
  stickyHeader = false,
  compact = true,
  bordered = true,
  tableFooter,
  className = '',
  viewId,
  exportFileName,
  enableViewControls = false,
}: FioriDataTableProps<T>) {
  const showControls = Boolean(viewId || enableViewControls);
  const showDelayedSkeleton = useDelayedLoading(loading, 400);

  const [internalSortKey, setInternalSortKey] = useState<string | undefined>(defaultSortKey);
  const [internalSortDirection, setInternalSortDirection] = useState<'asc' | 'desc'>(
    defaultSortDirection
  );
  const [internalPage, setInternalPage] = useState<number>(1);
  const [internalPageSize, setInternalPageSize] = useState<number>(defaultPageSize);

  // UX-04: Saved Table Views, column visibility & density
  const [viewPrefs, setViewPrefs] = useState<TableViewPreferences>(() =>
    viewId
      ? loadTableViewPrefs(viewId, compact)
      : {
          hiddenColumns: [],
          density: compact ? 'compact' : 'comfortable',
          quickSearch: '',
          activeViewId: null,
          savedViews: [],
        }
  );
  const [colPickerOpen, setColPickerOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [newViewName, setNewViewName] = useState('');

  // UX-08: Inline Keyboard Editing state
  const [editingCell, setEditingCell] = useState<{
    rowId: string;
    colKey: string;
    value: string;
    error: string | null;
    saving: boolean;
  } | null>(null);
  const [savedRowFlash, setSavedRowFlash] = useState<Record<string, boolean>>({});
  const editInputRef = useRef<HTMLInputElement>(null);

  const generatedErrorCode = useMemo(
    () => errorCode || `ERR-TBL-${Math.abs((viewId || 'GEN').length * 137 + 412)}`,
    [errorCode, viewId]
  );

  useEffect(() => {
    if (viewId) {
      setViewPrefs(loadTableViewPrefs(viewId, compact));
    }
  }, [viewId, compact]);

  const updatePrefs = (updater: (prev: TableViewPreferences) => TableViewPreferences) => {
    setViewPrefs(prev => {
      const next = updater(prev);
      if (viewId) saveTableViewPrefs(viewId, next);
      return next;
    });
  };

  useEffect(() => {
    if (editingCell) {
      window.setTimeout(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      }, 0);
    }
  }, [editingCell?.rowId, editingCell?.colKey]);

  const effectiveCompact = showControls ? viewPrefs.density === 'compact' : compact;

  const visibleColumns = useMemo(() => {
    if (!showControls || viewPrefs.hiddenColumns.length === 0) return columns;
    const hiddenSet = new Set(viewPrefs.hiddenColumns);
    const filtered = columns.filter(c => !hiddenSet.has(c.key));
    return filtered.length > 0 ? filtered : columns.slice(0, 1);
  }, [columns, showControls, viewPrefs.hiddenColumns]);

  const editableColKeys = useMemo(
    () => visibleColumns.filter(c => Boolean(c.editable)).map(c => c.key),
    [visibleColumns]
  );

  const activeSortKey = controlledSortKey !== undefined ? controlledSortKey : internalSortKey;
  const activeSortDirection =
    controlledSortDirection !== undefined ? controlledSortDirection : internalSortDirection;

  const handleSortClick = (col: FioriTableColumn<T>) => {
    if (!col.sortable) return;
    const nextDir: 'asc' | 'desc' =
      activeSortKey === col.key && activeSortDirection === 'asc' ? 'desc' : 'asc';
    if (onSortChange) {
      onSortChange(col.key, nextDir);
    } else {
      setInternalSortKey(col.key);
      setInternalSortDirection(nextDir);
      setInternalPage(1);
    }
  };

  const sortedData = useMemo(() => {
    if (onSortChange || !activeSortKey) return data;
    const targetCol = columns.find(c => c.key === activeSortKey);
    if (!targetCol || !targetCol.sortValue) return data;

    const extract = targetCol.sortValue;
    return [...data].sort((a, b) => {
      const av = extract(a);
      const bv = extract(b);
      let cmp = 0;
      if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv;
      } else {
        cmp = String(av ?? '').localeCompare(String(bv ?? ''), 'fa');
      }
      return activeSortDirection === 'asc' ? cmp : -cmp;
    });
  }, [data, columns, activeSortKey, activeSortDirection, onSortChange]);

  const useInternalPagination = !pagination && autoPaginate && sortedData.length > defaultPageSize;

  useEffect(() => {
    if (!useInternalPagination) return;
    const maxPages = Math.max(1, Math.ceil(sortedData.length / Math.max(1, internalPageSize)));
    if (internalPage > maxPages) {
      setInternalPage(1);
    }
  }, [useInternalPagination, sortedData.length, internalPageSize, internalPage]);

  const effectivePagination: FioriTablePagination | undefined = useMemo(() => {
    if (pagination) return pagination;
    if (!useInternalPagination) return undefined;
    return {
      currentPage: internalPage,
      pageSize: internalPageSize,
      totalItems: sortedData.length,
      onPageChange: setInternalPage,
      pageSizeOptions,
      onPageSizeChange: (nextSize: number) => {
        setInternalPageSize(nextSize);
        setInternalPage(1);
      },
    };
  }, [pagination, useInternalPagination, internalPage, internalPageSize, sortedData.length, pageSizeOptions]);

  const displayedData = useMemo(() => {
    if (!useInternalPagination) return sortedData;
    const startIdx = (internalPage - 1) * internalPageSize;
    return sortedData.slice(startIdx, startIdx + internalPageSize);
  }, [useInternalPagination, sortedData, internalPage, internalPageSize]);

  const totalPages = effectivePagination
    ? Math.max(1, Math.ceil(effectivePagination.totalItems / Math.max(1, effectivePagination.pageSize)))
    : 1;

  const startItem =
    effectivePagination && effectivePagination.totalItems > 0
      ? (effectivePagination.currentPage - 1) * effectivePagination.pageSize + 1
      : 0;
  const endItem = effectivePagination
    ? Math.min(effectivePagination.totalItems, effectivePagination.currentPage * effectivePagination.pageSize)
    : 0;

  // UX-04: Toggle column visibility
  const toggleColumnVisibility = (colKey: string) => {
    updatePrefs(prev => {
      const exists = prev.hiddenColumns.includes(colKey);
      if (!exists && visibleColumns.length <= 1) return prev; // keep at least 1 column
      return {
        ...prev,
        activeViewId: null,
        hiddenColumns: exists
          ? prev.hiddenColumns.filter(k => k !== colKey)
          : [...prev.hiddenColumns, colKey],
      };
    });
  };

  const setDensity = (density: TableDensity) => {
    updatePrefs(prev => ({ ...prev, density }));
  };

  const handleSaveNamedView = () => {
    const trimmed = newViewName.trim();
    if (!trimmed) return;
    const newId = `vw-${Date.now()}`;
    updatePrefs(prev => ({
      ...prev,
      activeViewId: newId,
      savedViews: [
        ...prev.savedViews,
        {
          id: newId,
          name: trimmed,
          hiddenColumns: prev.hiddenColumns,
          density: prev.density,
        },
      ],
    }));
    setNewViewName('');
    setViewMenuOpen(false);
  };

  const handleApplySavedView = (savedId: string) => {
    const target = viewPrefs.savedViews.find(v => v.id === savedId);
    if (!target) return;
    updatePrefs(prev => ({
      ...prev,
      activeViewId: target.id,
      hiddenColumns: target.hiddenColumns,
      density: target.density,
    }));
    setViewMenuOpen(false);
  };

  const handleDeleteSavedView = (savedId: string) => {
    updatePrefs(prev => ({
      ...prev,
      activeViewId: prev.activeViewId === savedId ? null : prev.activeViewId,
      savedViews: prev.savedViews.filter(v => v.id !== savedId),
    }));
  };

  // UX-04: Export ONLY currently visible columns
  const handleExportVisible = () => {
    const headers = visibleColumns.map(extractHeaderText);
    const rows = sortedData.map((row, idx) =>
      visibleColumns.map(col => {
        if (col.exportValue) return col.exportValue(row);
        if (col.sortValue) return col.sortValue(row);
        const rendered = col.render(row, idx);
        if (typeof rendered === 'string' || typeof rendered === 'number') return rendered;
        return '';
      })
    );
    exportVisibleTableCsv(headers, rows, exportFileName || viewId || 'kpims-table-export');
  };

  // UX-08: Inline cell editing helpers
  const startCellEdit = (row: T, rowId: string, col: FioriTableColumn<T>) => {
    if (!col.editable) return;
    setEditingCell({
      rowId,
      colKey: col.key,
      value: String(col.editable.getValue(row) ?? ''),
      error: null,
      saving: false,
    });
  };

  const commitCellEdit = async (
    row: T,
    rowIndex: number,
    col: FioriTableColumn<T>,
    moveDirection?: 'next' | 'prev'
  ) => {
    if (!editingCell || !col.editable) return;
    const rawVal = editingCell.value;
    if (col.editable.validate) {
      const validationMsg = col.editable.validate(rawVal, row);
      if (validationMsg) {
        setEditingCell(prev => (prev ? { ...prev, error: validationMsg } : null));
        return;
      }
    }
    setEditingCell(prev => (prev ? { ...prev, saving: true, error: null } : null));
    try {
      await col.editable.onCommit(row, rawVal);
      const rId = editingCell.rowId;
      setSavedRowFlash(prev => ({ ...prev, [rId]: true }));
      window.setTimeout(() => {
        setSavedRowFlash(prev => {
          const next = { ...prev };
          delete next[rId];
          return next;
        });
      }, 1800);

      if (moveDirection && editableColKeys.length > 0) {
        const curColIdx = editableColKeys.indexOf(col.key);
        let nextRowIdx = rowIndex;
        let nextColIdx = moveDirection === 'next' ? curColIdx + 1 : curColIdx - 1;
        if (nextColIdx >= editableColKeys.length) {
          nextColIdx = 0;
          nextRowIdx = rowIndex + 1;
        } else if (nextColIdx < 0) {
          nextColIdx = editableColKeys.length - 1;
          nextRowIdx = rowIndex - 1;
        }
        const targetRow = displayedData[nextRowIdx];
        const targetCol = visibleColumns.find(c => c.key === editableColKeys[nextColIdx]);
        if (targetRow && targetCol?.editable) {
          const nextRowId = rowKey(targetRow, nextRowIdx);
          startCellEdit(targetRow, nextRowId, targetCol);
          return;
        }
      }
      setEditingCell(null);
    } catch (err: any) {
      setEditingCell(prev =>
        prev
          ? { ...prev, saving: false, error: err?.message || 'ذخیره تغییر با خطا مواجه شد.' }
          : null
      );
    }
  };

  return (
    <div
      dir="rtl"
      className={`bg-[var(--fiori-bg-surface)] overflow-hidden ${
        bordered
          ? 'border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)]'
          : ''
      } ${className}`}
    >
      {toolbar}

      {/* UX-04: Saved Table Views, Column Visibility, Density & Visible-Column Export Bar */}
      {showControls && (
        <div className="no-print px-3 py-1.5 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Saved Views Picker */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setViewMenuOpen(v => !v);
                  setColPickerOpen(false);
                }}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Bookmark className="w-3 h-3 text-[var(--fiori-brand)]" />
                <span>
                  {viewPrefs.activeViewId
                    ? viewPrefs.savedViews.find(v => v.id === viewPrefs.activeViewId)?.name || 'نمای ذخیره'
                    : 'نماهای جدول'}
                </span>
              </button>
              {viewMenuOpen && (
                <div className="absolute right-0 top-full mt-1 w-64 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] shadow-[var(--fiori-shadow-popover)] p-2.5 z-30 space-y-2">
                  <div className="text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                    ذخیره چیدمان فعلی به عنوان نمای جدید
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={newViewName}
                      onChange={e => setNewViewName(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveNamedView();
                        }
                      }}
                      placeholder="نام نما (مثلاً نمای مدیر تولید)..."
                      className="fiori-input flex-1 px-2 py-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={handleSaveNamedView}
                      className="sap-btn-emphasized px-2 py-1 text-[11px] inline-flex items-center cursor-pointer"
                      title="ذخیره نما"
                    >
                      <Save className="w-3 h-3" />
                    </button>
                  </div>
                  {viewPrefs.savedViews.length > 0 && (
                    <div className="border-t border-[var(--fiori-border-subtle)] pt-1.5 space-y-1 max-h-36 overflow-y-auto">
                      {viewPrefs.savedViews.map(vw => (
                        <div
                          key={vw.id}
                          className="flex items-center justify-between gap-1 text-[11px]"
                        >
                          <button
                            type="button"
                            onClick={() => handleApplySavedView(vw.id)}
                            className={`flex-1 text-right px-1.5 py-1 rounded-[var(--fiori-radius-sm)] cursor-pointer truncate ${
                              viewPrefs.activeViewId === vw.id
                                ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-semibold'
                                : 'hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)]'
                            }`}
                          >
                            {vw.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedView(vw.id)}
                            className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                            title="حذف نما"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Column Visibility Picker */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setColPickerOpen(v => !v);
                  setViewMenuOpen(false);
                }}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Columns3 className="w-3 h-3 text-[var(--fiori-brand)]" />
                <span>
                  ستون‌ها ({toPersianDigits(visibleColumns.length)}/{toPersianDigits(columns.length)})
                </span>
              </button>
              {colPickerOpen && (
                <div className="absolute right-0 top-full mt-1 w-56 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] shadow-[var(--fiori-shadow-popover)] p-2 z-30 space-y-1 max-h-60 overflow-y-auto">
                  {columns.map(col => {
                    const isVisible = !viewPrefs.hiddenColumns.includes(col.key);
                    return (
                      <label
                        key={col.key}
                        className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[var(--fiori-bg-hover)] cursor-pointer text-[11px] text-[var(--fiori-text-primary)]"
                      >
                        <input
                          type="checkbox"
                          checked={isVisible}
                          onChange={() => toggleColumnVisibility(col.key)}
                          className="w-3.5 h-3.5 accent-[var(--fiori-brand)] cursor-pointer"
                        />
                        <span className="truncate">{extractHeaderText(col)}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Density Toggle */}
            <button
              type="button"
              onClick={() =>
                setDensity(viewPrefs.density === 'compact' ? 'comfortable' : 'compact')
              }
              title="تغییر تراکم ردیف‌های جدول"
              className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Rows3 className="w-3 h-3 text-[var(--fiori-brand)]" />
              <span>{viewPrefs.density === 'compact' ? 'نمای فشرده' : 'نمای راحت'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {editableColKeys.length > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 text-[10px] text-[var(--fiori-text-secondary)]">
                <Edit3 className="w-3 h-3 text-[var(--fiori-brand)]" />
                <span>ویرایش درون‌خطی با Enter / Tab</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleExportVisible}
              title="خروجی اکسل (CSV) فقط از ستون‌های قابل مشاهده فعلی"
              className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3 h-3 text-[var(--fiori-positive)]" />
              <span>خروجی Excel</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 bg-[var(--fiori-bg-surface)] border-b border-[var(--fiori-border-subtle)]">
          <FioriMessageStrip
            tone="error"
            title="خطا در بارگذاری اطلاعات جدول"
            actions={
              onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>تلاش مجدد</span>
                </button>
              )
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <span>{error}</span>
              <span dir="ltr" className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-[var(--fiori-negative-border)]">
                {generatedErrorCode}
              </span>
            </div>
          </FioriMessageStrip>
        </div>
      )}

      <div
        className={`relative overflow-x-auto ${maxHeight ? 'overflow-y-auto' : ''}`}
        style={maxHeight ? { maxHeight } : undefined}
      >
        {showDelayedSkeleton && sortedData.length > 0 && (
          <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-center bg-white/85 backdrop-blur-[1px] py-1.5 border-b border-[var(--fiori-border-subtle)]">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--fiori-brand)]">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>در حال بروزرسانی اطلاعات...</span>
            </span>
          </div>
        )}

        <table
          className={`w-full text-right text-xs ${
            effectiveCompact ? 'sap-table-compact' : ''
          }`}
        >
          <thead
            className={
              stickyHeader || maxHeight
                ? 'sticky top-0 z-10 bg-[var(--fiori-bg-subtle)] shadow-[0_1px_0_var(--fiori-border-default)]'
                : ''
            }
          >
            <tr>
              {visibleColumns.map(col => {
                const alignCls = ALIGN_CLS[col.align || 'right'];
                const hideCls = col.hideBelow ? HIDE_BELOW_CLS[col.hideBelow] : '';
                const isSorted = activeSortKey === col.key;

                return (
                  <th
                    key={col.key}
                    style={col.width ? { width: col.width } : undefined}
                    className={`whitespace-nowrap text-[var(--fiori-text-secondary)] select-none ${alignCls} ${hideCls} ${
                      col.headerClassName || ''
                    }`}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => handleSortClick(col)}
                        className="inline-flex items-center gap-1 font-semibold text-inherit hover:text-[var(--fiori-brand)] transition cursor-pointer"
                      >
                        <span>{col.header}</span>
                        {isSorted ? (
                          activeSortDirection === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-[var(--fiori-brand)]" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-[var(--fiori-brand)]" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-45" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)] tabular-nums">
            {showDelayedSkeleton && sortedData.length === 0 ? (
              Array.from({ length: loadingRows }).map((_, skIdx) => (
                <tr key={`sk-${skIdx}`} aria-hidden="true">
                  {visibleColumns.map(col => {
                    const hideCls = col.hideBelow ? HIDE_BELOW_CLS[col.hideBelow] : '';
                    return (
                      <td key={col.key} className={hideCls}>
                        <div className="h-3.5 rounded bg-[var(--fiori-bg-hover)] animate-pulse w-3/4" />
                      </td>
                    );
                  })}
                </tr>
              ))
            ) : displayedData.length === 0 && !loading ? (
              <tr>
                <td colSpan={visibleColumns.length} className="!p-0">
                  {emptyState || (
                    <div className="py-10 text-center text-xs text-[var(--fiori-text-secondary)]">
                      هیچ رکوردی برای نمایش وجود ندارد.
                    </div>
                  )}
                </td>
              </tr>
            ) : (
              displayedData.map((row, rowIndex) => {
                const key = rowKey(row, rowIndex);
                const customRowClass = rowClassName ? rowClassName(row, rowIndex) : '';
                const isInteractive = Boolean(onRowClick);
                const isExpanded = Boolean(expandedRowKeys && expandedRowKeys[key] && renderExpandedRow);
                const isRecentlySaved = Boolean(savedRowFlash[key]);

                return (
                  <React.Fragment key={key}>
                    <tr
                      tabIndex={isInteractive ? 0 : undefined}
                      onClick={isInteractive ? () => onRowClick?.(row) : undefined}
                      onKeyDown={
                        isInteractive
                          ? e => {
                              if (e.key === 'Enter' && e.target === e.currentTarget) {
                                e.preventDefault();
                                onRowClick?.(row);
                              }
                            }
                          : undefined
                      }
                      className={`${
                        isInteractive
                          ? 'cursor-pointer hover:bg-[var(--fiori-bg-selected)]/60 focus-visible:outline-2 focus-visible:outline-[var(--fiori-border-focus)]'
                          : 'hover:bg-[var(--fiori-bg-hover)]/65'
                      } ${isExpanded ? 'bg-[var(--fiori-brand-bg)]/35' : ''} ${
                        isRecentlySaved ? 'bg-[var(--fiori-positive-bg)]/70' : ''
                      } transition-colors ${customRowClass}`}
                    >
                      {visibleColumns.map((col, colIdx) => {
                        const alignCls = ALIGN_CLS[col.align || 'right'];
                        const hideCls = col.hideBelow ? HIDE_BELOW_CLS[col.hideBelow] : '';
                        const dynamicCellCls =
                          typeof col.cellClassName === 'function'
                            ? col.cellClassName(row, rowIndex)
                            : col.cellClassName || '';
                        const isEditingThisCell =
                          editingCell?.rowId === key && editingCell?.colKey === col.key;

                        return (
                          <td
                            key={col.key}
                            onClick={
                              col.editable
                                ? e => {
                                    e.stopPropagation();
                                    if (!isEditingThisCell) startCellEdit(row, key, col);
                                  }
                                : undefined
                            }
                            onKeyDown={
                              col.editable && !isEditingThisCell
                                ? e => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      startCellEdit(row, key, col);
                                    }
                                  }
                                : undefined
                            }
                            tabIndex={col.editable && !isEditingThisCell ? 0 : undefined}
                            className={`${alignCls} ${hideCls} ${
                              col.nowrap ? 'whitespace-nowrap' : ''
                            } ${col.isMono ? 'font-mono' : ''} ${
                              col.editable
                                ? 'cursor-text hover:bg-[var(--fiori-brand-bg)]/40 focus-visible:outline-2 focus-visible:outline-[var(--fiori-brand)]'
                                : ''
                            } ${!effectiveCompact ? '!py-3' : ''} ${dynamicCellCls}`}
                          >
                            {isEditingThisCell && editingCell ? (
                              <div className="space-y-1" onClick={e => e.stopPropagation()}>
                                <input
                                  ref={editInputRef}
                                  type={col.editable?.type || 'text'}
                                  step={col.editable?.type === 'number' ? 'any' : undefined}
                                  value={editingCell.value}
                                  disabled={editingCell.saving}
                                  placeholder={col.editable?.placeholder}
                                  onChange={e =>
                                    setEditingCell(prev =>
                                      prev ? { ...prev, value: e.target.value, error: null } : null
                                    )
                                  }
                                  onKeyDown={e => {
                                    if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingCell(null);
                                    } else if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitCellEdit(row, rowIndex, col);
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      void commitCellEdit(
                                        row,
                                        rowIndex,
                                        col,
                                        e.shiftKey ? 'prev' : 'next'
                                      );
                                    }
                                  }}
                                  onBlur={() => {
                                    if (!editingCell.saving) {
                                      void commitCellEdit(row, rowIndex, col);
                                    }
                                  }}
                                  className="fiori-input w-full min-w-[78px] px-1.5 py-0.5 text-xs font-mono"
                                />
                                {editingCell.error && (
                                  <div className="text-[10px] font-medium text-[var(--fiori-negative)] leading-tight">
                                    {editingCell.error}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1 max-w-full">
                                {colIdx === 0 && isRecentlySaved && (
                                  <Check
                                    className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0"
                                    aria-label="ذخیره شد"
                                  />
                                )}
                                {col.isLtrCode ? (
                                  <span className="fiori-ltr-code font-mono">
                                    {col.render(row, rowIndex)}
                                  </span>
                                ) : (
                                  col.render(row, rowIndex)
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    {isExpanded && renderExpandedRow && (
                      <tr className="bg-[var(--fiori-bg-subtle)]/75 hover:!bg-[var(--fiori-bg-subtle)]/75">
                        <td colSpan={visibleColumns.length} className="!p-0">
                          {renderExpandedRow(row, rowIndex)}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
          {tableFooter && sortedData.length > 0 && <tfoot>{tableFooter}</tfoot>}
        </table>
      </div>

      {/* Pagination Footer */}
      {effectivePagination && effectivePagination.totalItems > 0 && (
        <div className="no-print px-3.5 py-2 bg-[var(--fiori-bg-subtle)] border-t border-[var(--fiori-border-default)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--fiori-text-secondary)]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono tabular-nums">
              نمایش {toPersianDigits(startItem)} تا {toPersianDigits(endItem)} از{' '}
              {toPersianDigits(effectivePagination.totalItems)} ردیف
            </span>
            {effectivePagination.pageSizeOptions && effectivePagination.onPageSizeChange && (
              <label className="inline-flex items-center gap-1.5 text-[11px]">
                <span>تعداد در صفحه:</span>
                <select
                  value={effectivePagination.pageSize}
                  onChange={e => effectivePagination.onPageSizeChange?.(Number(e.target.value))}
                  className="bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-1.5 py-0.5 text-[11px] font-mono text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                >
                  {effectivePagination.pageSizeOptions.map(opt => (
                    <option key={opt} value={opt}>
                      {toPersianDigits(opt)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <span className="text-[11px] font-mono tabular-nums ml-1.5">
                صفحه {toPersianDigits(effectivePagination.currentPage)} از{' '}
                {toPersianDigits(totalPages)}
              </span>
              <button
                type="button"
                onClick={() => effectivePagination.onPageChange(1)}
                disabled={effectivePagination.currentPage <= 1}
                title="صفحه اول"
                className="sap-btn-standard px-1.5 py-1 text-[11px] inline-flex items-center disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  effectivePagination.onPageChange(Math.max(1, effectivePagination.currentPage - 1))
                }
                disabled={effectivePagination.currentPage <= 1}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>قبلی</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  effectivePagination.onPageChange(
                    Math.min(totalPages, effectivePagination.currentPage + 1)
                  )
                }
                disabled={effectivePagination.currentPage >= totalPages}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <span>بعدی</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => effectivePagination.onPageChange(totalPages)}
                disabled={effectivePagination.currentPage >= totalPages}
                title="صفحه آخر"
                className="sap-btn-standard px-1.5 py-1 text-[11px] inline-flex items-center disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
