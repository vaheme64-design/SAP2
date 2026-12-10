import React, { useState } from 'react';
import { AlertCircle, Check, Copy, RefreshCw } from 'lucide-react';
import { useDelayedLoading } from '../../hooks/useFocusTrap';
import { EmptyState, EmptyStateVariant } from '../common/EmptyState';
import { TableSkeleton } from './Skeleton';

/* ============================================================================
   1. <Code> — Strict LTR Isolated Identifier Component (UX-10)
   Locks part codes, MO numbers, heat numbers, and coil IDs so Latin codes like
   "123-B" or "MO-2026-01" never invert inside Persian RTL sentences.
   ============================================================================ */
export interface CodeProps {
  children?: React.ReactNode;
  value?: React.ReactNode;
  copyable?: boolean;
  className?: string;
  title?: string;
}

export const Code: React.FC<CodeProps> = ({
  children,
  value,
  copyable = false,
  className = '',
  title,
}) => {
  const [copied, setCopied] = useState(false);
  const content = value !== undefined ? value : children;
  const textVal = typeof content === 'string' || typeof content === 'number' ? String(content) : '';

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!textVal) return;
    navigator.clipboard?.writeText(textVal).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <span
      dir="ltr"
      title={title || textVal || undefined}
      className={`fiori-ltr-code font-mono text-[11px] font-semibold text-[var(--fiori-text-primary)] tracking-normal inline-flex items-center gap-1 ${className}`}
      style={{ unicodeBidi: 'isolate' }}
    >
      <span>{content}</span>
      {copyable && textVal && (
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`کپی کد ${textVal}`}
          className="no-print p-0.5 rounded text-[var(--fiori-text-muted)] hover:text-[var(--fiori-brand)] cursor-pointer fiori-focus-ring"
        >
          {copied ? <Check className="w-3 h-3 text-[var(--fiori-positive)]" /> : <Copy className="w-3 h-3" />}
        </button>
      )}
    </span>
  );
};

/* ============================================================================
   2. Unified Base Primitives (UX-03): UiButton, UiInput, UiBadge
   ============================================================================ */
export type UiButtonVariant = 'primary' | 'secondary' | 'positive' | 'danger' | 'ghost';
export type UiButtonSize = 'sm' | 'md';

export interface UiButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: UiButtonVariant;
  size?: UiButtonSize;
  loading?: boolean;
}

const BTN_VARIANT: Record<UiButtonVariant, string> = {
  primary: 'sap-btn-emphasized',
  secondary: 'sap-btn-standard',
  positive: 'fiori-btn-positive',
  danger: 'fiori-btn-danger',
  ghost: 'fiori-btn-ghost',
};

const BTN_SIZE: Record<UiButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[11px]',
  md: 'h-8 px-3.5 text-xs',
};

export const UiButton: React.FC<UiButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    disabled={disabled || loading}
    className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed fiori-focus-ring ${BTN_VARIANT[variant]} ${BTN_SIZE[size]} ${className}`}
    {...rest}
  >
    {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />}
    {children}
  </button>
);

export interface UiInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string | null;
  hint?: string;
}

export const UiInput = React.forwardRef<HTMLInputElement, UiInputProps>(
  ({ label, error, hint, className = '', id, ...rest }, ref) => (
    <div className="space-y-1">
      {label && (
        <label htmlFor={id} className="block text-[11px] font-semibold text-[var(--fiori-text-primary)]">
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={id}
        aria-invalid={Boolean(error) || undefined}
        className={`fiori-input w-full ${
          error ? 'border-[var(--fiori-negative)] focus:border-[var(--fiori-negative)]' : ''
        } ${className}`}
        {...rest}
      />
      {error ? (
        <div role="alert" className="text-[10.5px] text-[var(--fiori-negative)] font-medium">
          {error}
        </div>
      ) : hint ? (
        <div className="text-[10.5px] text-[var(--fiori-text-muted)]">{hint}</div>
      ) : null}
    </div>
  ),
);
UiInput.displayName = 'UiInput';

export type UiBadgeTone = 'neutral' | 'brand' | 'positive' | 'warning' | 'danger';

const BADGE_TONE: Record<UiBadgeTone, string> = {
  neutral: 'text-[var(--fiori-text-secondary)]',
  brand: 'text-[var(--fiori-brand)]',
  positive: 'text-[var(--fiori-positive)]',
  warning: 'text-[var(--fiori-critical)]',
  danger: 'text-[var(--fiori-negative)]',
};

export interface UiBadgeProps {
  tone?: UiBadgeTone;
  children: React.ReactNode;
  className?: string;
}

export const UiBadge: React.FC<UiBadgeProps> = ({ tone = 'neutral', children, className = '' }) => (
  <span className={`inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap ${BADGE_TONE[tone]} ${className}`}>
    {children}
  </span>
);

/* ============================================================================
   3. Unified 3-State Wrapper (UX-05): Loading (>400ms), Error (with Event Code & Retry), Empty
   ============================================================================ */
export interface DataStateViewProps {
  loading: boolean;
  error?: string | null;
  errorCode?: string;
  onRetry?: () => void;
  isEmpty?: boolean;
  emptyVariant?: EmptyStateVariant;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  skeleton?: React.ReactNode;
  children: React.ReactNode;
}

export const DataStateView: React.FC<DataStateViewProps> = ({
  loading,
  error,
  errorCode,
  onRetry,
  isEmpty = false,
  emptyVariant = 'NO_DATA',
  emptyTitle,
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  skeleton,
  children,
}) => {
  const showSkeleton = useDelayedLoading(loading, 400);
  const stableEventCode = React.useMemo(
    () => errorCode || `ERR-${String(Date.now()).slice(-6)}`,
    [errorCode, error],
  );

  if (loading && isEmpty) {
    if (!showSkeleton) {
      return <div className="min-h-[140px]" aria-busy="true" />;
    }
    return <>{skeleton || <TableSkeleton rows={5} columns={6} />}</>;
  }

  if (error) {
    return (
      <div
        role="alert"
        dir="rtl"
        className="p-5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-negative-border)] bg-[var(--fiori-negative-bg)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 text-[var(--fiori-negative)] shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-[var(--fiori-negative)]">
              خطا در دریافت یا پردازش اطلاعات
            </div>
            <p className="text-[var(--fiori-text-primary)] leading-relaxed">{error}</p>
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">
              کد رخداد جهت پیگیری: <Code copyable>{stableEventCode}</Code>
            </div>
          </div>
        </div>
        {onRetry && (
          <UiButton variant="secondary" size="sm" onClick={onRetry}>
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تلاش مجدد</span>
          </UiButton>
        )}
      </div>
    );
  }

  if (isEmpty) {
    return (
      <EmptyState
        variant={emptyVariant}
        title={emptyTitle}
        description={emptyDescription}
        actionLabel={emptyActionLabel}
        onAction={onEmptyAction}
      />
    );
  }

  return <>{children}</>;
};
