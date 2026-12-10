import { useEffect, useRef } from 'react';
import { normalizeNumericInputString } from '../components/fiori/ui/FioriNumericInput';

export interface EnterToNextFormOptions {
  formRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  /** Invoked when user presses Enter on the last focusable field (submit & stay for next entry) */
  onSubmitAndStay?: () => void;
  /** Invoked when user presses Shift+Enter anywhere in the form (submit & close) */
  onSubmitAndClose?: () => void;
}

const FOCUSABLE_SELECTOR =
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"])';

/**
 * UX-3: Keyboard-first ERP data entry hook:
 * - Enter moves focus cleanly to the next input field
 * - Enter on the last field triggers submit & stay open for rapid voucher entry
 * - Shift+Enter submits and closes the modal/form
 */
export function useEnterToNextForm({
  formRef,
  enabled = true,
  onSubmitAndStay,
  onSubmitAndClose,
}: EnterToNextFormOptions): void {
  const stayRef = useRef(onSubmitAndStay);
  const closeRef = useRef(onSubmitAndClose);
  stayRef.current = onSubmitAndStay;
  closeRef.current = onSubmitAndClose;

  useEffect(() => {
    if (!enabled) return;
    const container = formRef.current;
    if (!container) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.tagName === 'TEXTAREA' && !e.shiftKey) return;
      if (target.tagName === 'BUTTON') return;

      if (e.shiftKey) {
        e.preventDefault();
        closeRef.current?.();
        return;
      }

      const fields = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        el => el.offsetParent !== null
      );
      const idx = fields.indexOf(target);
      if (idx === -1) return;

      e.preventDefault();
      if (idx < fields.length - 1) {
        const nextField = fields[idx + 1];
        nextField.focus();
        if (nextField instanceof HTMLInputElement && nextField.select) {
          nextField.select();
        }
      } else {
        stayRef.current?.();
      }
    };

    container.addEventListener('keydown', handleKeyDown);
    return () => container.removeEventListener('keydown', handleKeyDown);
  }, [formRef, enabled]);
}

export interface GlobalBarcodeScannerOptions {
  enabled?: boolean;
  /** Optional expected prefix (e.g. 'COIL-' or 'MO-'); empty accepts any rapid scan */
  prefix?: string;
  minLength?: number;
  maxInterKeyMs?: number;
  onScan: (scannedCode: string) => void;
}

/**
 * UX-3: Focus-free hardware barcode/QR scanner listener.
 * Captures rapid scanner bursts when no input element is focused and routes them to `onScan`.
 */
export function useGlobalBarcodeScanner({
  enabled = true,
  prefix = '',
  minLength = 5,
  maxInterKeyMs = 55,
  onScan,
}: GlobalBarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let buffer = '';
    let lastKeyAt = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        buffer = '';
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = Date.now();
      if (now - lastKeyAt > maxInterKeyMs * 3) {
        buffer = '';
      }
      lastKeyAt = now;

      if (e.key === 'Enter') {
        const trimmed = buffer.trim();
        buffer = '';
        if (trimmed.length >= minLength) {
          if (!prefix || trimmed.toUpperCase().startsWith(prefix.toUpperCase())) {
            e.preventDefault();
            // Normalize Persian/Arabic keypad digits if OS layout is Persian
            const cleanCode = /[۰-۹٠-٩]/.test(trimmed)
              ? trimmed.replace(/[۰-۹٠-٩]/g, ch => normalizeNumericInputString(ch))
              : trimmed;
            onScanRef.current(cleanCode);
          }
        }
        return;
      }

      if (e.key.length === 1) {
        buffer += e.key;
        if (buffer.length > 128) {
          buffer = buffer.slice(-128);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, prefix, minLength, maxInterKeyMs]);
}
