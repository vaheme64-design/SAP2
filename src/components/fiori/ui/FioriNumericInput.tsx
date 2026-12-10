import React, { useMemo, useState } from 'react';
import { toPersianDigits } from '../../../utils/formatters';

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/**
 * UX-6: Converts Persian/Arabic numerals and decimal/thousands separators to canonical ASCII numeric text.
 */
export function normalizeNumericInputString(raw: string): string {
  let out = '';
  for (const ch of String(raw || '')) {
    const pIdx = PERSIAN_DIGITS.indexOf(ch);
    if (pIdx >= 0) {
      out += String(pIdx);
      continue;
    }
    const aIdx = ARABIC_DIGITS.indexOf(ch);
    if (aIdx >= 0) {
      out += String(aIdx);
      continue;
    }
    if (ch === '٫' || ch === '/') {
      out += '.';
      continue;
    }
    if (ch === ',' || ch === '٬' || ch === ' ' || ch === '_') {
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.' || ch === '-') {
      out += ch;
    }
  }
  return out;
}

export function formatWithThousandsSeparator(canonical: string): string {
  if (!canonical) return '';
  const isNeg = canonical.startsWith('-');
  const unsigned = isNeg ? canonical.slice(1) : canonical;
  const [intPart, decPart] = unsigned.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const joined = decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
  return isNeg ? `-${joined}` : joined;
}

export interface FioriNumericInputProps {
  value: number | '' | null | undefined;
  onChange: (numValue: number | null, rawCanonical: string) => void;
  unit?: string;
  min?: number;
  max?: number;
  /** Soft upper-bound sanity threshold (e.g. catches 5000 entered instead of 500 before submit) */
  softMaxWarning?: number;
  allowDecimals?: boolean;
  required?: boolean;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  name?: string;
  onValidityChange?: (error: string | null) => void;
}

/**
 * UX-6: Unified Persian/Arabic-aware numeric input with live thousands grouping,
 * inline unit badge, and real-time upper/lower bound validation.
 */
export const FioriNumericInput: React.FC<FioriNumericInputProps> = ({
  value,
  onChange,
  unit,
  min = 0,
  max,
  softMaxWarning,
  allowDecimals = true,
  required = false,
  label,
  placeholder = '۰',
  disabled = false,
  className = '',
  id,
  name,
  onValidityChange,
}) => {
  const [focused, setFocused] = useState(false);
  const [draftText, setDraftText] = useState<string>('');

  const canonicalValue = useMemo(() => {
    if (focused) return draftText;
    if (value === null || value === undefined || value === '') return '';
    return Number.isFinite(Number(value)) ? String(value) : '';
  }, [focused, draftText, value]);

  const numericValue = useMemo(() => {
    if (!canonicalValue || canonicalValue === '-' || canonicalValue === '.') return null;
    const parsed = Number(canonicalValue);
    return Number.isFinite(parsed) ? parsed : null;
  }, [canonicalValue]);

  const validationError = useMemo(() => {
    if (required && (canonicalValue === '' || numericValue === null)) {
      return 'وارد کردن مقدار الزامی است.';
    }
    if (canonicalValue !== '' && numericValue === null) {
      return 'مقدار عددی نامعتبر است.';
    }
    if (numericValue !== null) {
      if (min !== undefined && numericValue < min) {
        return `مقدار نمی‌تواند کمتر از ${toPersianDigits(min.toLocaleString('en-US'))} باشد.`;
      }
      if (max !== undefined && numericValue > max) {
        return `مقدار از حد مجاز (${toPersianDigits(max.toLocaleString('en-US'))}${unit ? ` ${unit}` : ''}) بیشتر است.`;
      }
    }
    return null;
  }, [required, canonicalValue, numericValue, min, max, unit]);

  const softWarning = useMemo(() => {
    if (validationError || numericValue === null || softMaxWarning === undefined) return null;
    if (numericValue > softMaxWarning) {
      return `هشدار کنترل عددی: مقدار واردشده (${toPersianDigits(numericValue.toLocaleString('en-US'))}) از سقف متعارف (${toPersianDigits(softMaxWarning.toLocaleString('en-US'))}) بالاتر است؛ لطفاً رقم‌ها را بررسی کنید.`;
    }
    return null;
  }, [validationError, numericValue, softMaxWarning]);

  const displayText = focused
    ? formatWithThousandsSeparator(canonicalValue)
    : canonicalValue
      ? toPersianDigits(formatWithThousandsSeparator(canonicalValue))
      : '';

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let normalized = normalizeNumericInputString(e.target.value);
    if (!allowDecimals) {
      normalized = normalized.replace(/\./g, '');
    } else {
      const firstDot = normalized.indexOf('.');
      if (firstDot >= 0) {
        normalized =
          normalized.slice(0, firstDot + 1) + normalized.slice(firstDot + 1).replace(/\./g, '');
      }
    }
    if (min !== undefined && min >= 0) {
      normalized = normalized.replace(/-/g, '');
    }
    setDraftText(normalized);
    const parsed = normalized === '' || normalized === '-' || normalized === '.' ? null : Number(normalized);
    const safeNum = parsed !== null && Number.isFinite(parsed) ? parsed : null;
    onChange(safeNum, normalized);

    if (onValidityChange) {
      if (safeNum !== null && max !== undefined && safeNum > max) {
        onValidityChange(`مقدار از حد مجاز (${max}) بیشتر است.`);
      } else if (safeNum !== null && min !== undefined && safeNum < min) {
        onValidityChange(`مقدار کمتر از حداقل (${min}) است.`);
      } else {
        onValidityChange(null);
      }
    }
  };

  return (
    <div className={`space-y-1 ${className}`}>
      {label && (
        <label
          htmlFor={id}
          className="block text-[11px] font-medium text-[var(--fiori-text-secondary)]"
        >
          {label}
          {required && <span className="text-[var(--fiori-negative)] mr-0.5">*</span>}
        </label>
      )}
      <div className="relative flex items-center">
        <input
          id={id}
          name={name}
          type="text"
          inputMode={allowDecimals ? 'decimal' : 'numeric'}
          dir="ltr"
          disabled={disabled}
          value={displayText}
          placeholder={placeholder}
          onFocus={() => {
            setFocused(true);
            setDraftText(
              value === null || value === undefined || value === '' ? '' : String(value)
            );
          }}
          onBlur={() => setFocused(false)}
          onChange={handleChange}
          aria-invalid={Boolean(validationError)}
          className={`fiori-input w-full font-mono text-left tabular-nums py-1.5 px-2.5 ${
            unit ? 'pl-12' : ''
          } ${
            validationError
              ? '!border-[var(--fiori-negative)] focus:!border-[var(--fiori-negative)]'
              : softWarning
                ? '!border-[var(--fiori-critical)]'
                : ''
          }`}
        />
        {unit && (
          <span className="absolute left-1.5 px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)] pointer-events-none select-none">
            {unit}
          </span>
        )}
      </div>
      {validationError && (
        <p role="alert" className="text-[11px] text-[var(--fiori-negative)] leading-tight">
          {validationError}
        </p>
      )}
      {!validationError && softWarning && (
        <p className="text-[11px] text-[var(--fiori-critical)] leading-tight">{softWarning}</p>
      )}
    </div>
  );
};
