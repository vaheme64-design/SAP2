import { RefObject, useEffect, useRef, useState } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const PREFERRED_INITIAL_FOCUS_SELECTOR = [
  'input:not([disabled]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
  'textarea:not([disabled])',
  'select:not([disabled])',
].join(', ');

/**
 * Accessibility focus trap for dialogs & drawers (UX-11):
 * - Traps Tab / Shift+Tab inside containerRef
 * - Closes on Escape (unless disabled)
 * - Restores focus to the triggering element on unmount/close
 * - Uses a ref for onEscape so parent re-renders (e.g. typing in inputs)
 *   never tear down the trap or steal focus back to the close button.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape?: () => void,
): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const container = containerRef.current;

    const getFocusable = (): HTMLElement[] => {
      if (!container) return [];
      return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        el => el.offsetParent !== null || el === document.activeElement,
      );
    };

    const focusTimer = window.setTimeout(() => {
      if (!container || container.contains(document.activeElement)) return;
      const preferredInput = Array.from(
        container.querySelectorAll<HTMLElement>(PREFERRED_INITIAL_FOCUS_SELECTOR),
      ).find(el => el.offsetParent !== null);
      if (preferredInput) {
        preferredInput.focus();
        return;
      }
      const list = getFocusable();
      if (list.length > 0) {
        list[0].focus();
      }
    }, 20);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onEscapeRef.current) {
        e.preventDefault();
        onEscapeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = getFocusable();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first || !container?.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !container?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        try {
          previouslyFocused.focus();
        } catch {
          // ignore if element was unmounted
        }
      }
    };
  }, [containerRef, active]);
}

/**
 * Delays showing loading skeletons by `delayMs` (default 400ms per UX-05)
 * so fast API responses never cause layout flicker.
 */
export function useDelayedLoading(loading: boolean, delayMs = 400): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!loading) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [loading, delayMs]);

  return visible;
}
