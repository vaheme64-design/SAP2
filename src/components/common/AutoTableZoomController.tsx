import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ZoomControlBar } from './ZoomControlBar';

interface ManagedTableAnchor {
  id: string;
  tableEl: HTMLTableElement;
  top: number;
  left: number;
}

interface AutoTableZoomControllerProps {
  containerRef: React.RefObject<HTMLElement | null>;
  routeKey: string;
  pageZoom: number;
}

/**
 * Automatically attaches a crisp, React-safe Zoom In / Zoom Out bar to any
 * raw data <table> inside the workspace that is not already managed by
 * FioriDataTable or StandardTable. Never mutates React-owned parent DOM trees.
 */
export const AutoTableZoomController: React.FC<AutoTableZoomControllerProps> = ({
  containerRef,
  routeKey,
  pageZoom,
}) => {
  const idMapRef = useRef<WeakMap<HTMLTableElement, string>>(new WeakMap());
  const nextIdRef = useRef(1);
  const [anchors, setAnchors] = useState<ManagedTableAnchor[]>([]);
  const [zoomMap, setZoomMap] = useState<Record<string, number>>({});
  const zoomMapRef = useRef<Record<string, number>>({});
  zoomMapRef.current = zoomMap;

  const getTableId = useCallback((el: HTMLTableElement): string => {
    let id = idMapRef.current.get(el);
    if (!id) {
      id = `auto-tbl-${nextIdRef.current++}`;
      idMapRef.current.set(el, id);
    }
    return id;
  }, []);

  const scanTables = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const tables = Array.from(container.querySelectorAll('table'));
    const nextAnchors: ManagedTableAnchor[] = [];

    for (const table of tables) {
      // Skip tables that already have native FioriDataTable / StandardTable zoom
      if (
        table.getAttribute('data-kpims-table-zoom') === 'managed' ||
        table.closest('[data-kpims-table-zoom="managed"]') ||
        table.closest('.no-table-zoom') ||
        table.closest('.fixed')
      ) {
        continue;
      }

      // Only enhance real data tables with headers
      if (!table.querySelector('thead')) continue;

      // Anchor to the table's immediate scroll wrapper if available, else table itself
      const wrapper =
        (table.parentElement &&
        (table.parentElement.classList.contains('overflow-x-auto') ||
          table.parentElement.classList.contains('overflow-auto'))
          ? table.parentElement
          : table) as HTMLElement;

      const rect = wrapper.getBoundingClientRect();
      if (rect.width < 260 || rect.height < 48) continue;

      const id = getTableId(table);
      const currentZoom = zoomMapRef.current[id] ?? 100;
      const desiredZoomStr = currentZoom === 100 ? '' : String(currentZoom / 100);
      if ((table.style as CSSStyleDeclaration & { zoom?: string }).zoom !== desiredZoomStr) {
        (table.style as CSSStyleDeclaration & { zoom?: string }).zoom = desiredZoomStr;
      }

      // Position neatly straddling the top-left border of the table container (RTL-friendly, clear of right-aligned titles)
      const top = Math.max(4, Math.round(rect.top - containerRect.top - 12));
      const left = Math.max(8, Math.round(rect.left - containerRect.left + 8));

      nextAnchors.push({ id, tableEl: table, top, left });
    }

    setAnchors(prev => {
      if (
        prev.length === nextAnchors.length &&
        prev.every(
          (item, idx) =>
            item.id === nextAnchors[idx].id &&
            Math.abs(item.top - nextAnchors[idx].top) <= 1 &&
            Math.abs(item.left - nextAnchors[idx].left) <= 1
        )
      ) {
        return prev;
      }
      return nextAnchors;
    });
  }, [containerRef, getTableId]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let rafId: number | null = null;
    const scheduleScan = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        scanTables();
      });
    };

    scheduleScan();
    const lateTimer = window.setTimeout(scheduleScan, 250);

    const mutationObserver = new MutationObserver(scheduleScan);
    mutationObserver.observe(container, {
      childList: true,
      subtree: true,
    });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleScan) : null;
    resizeObserver?.observe(container);

    window.addEventListener('resize', scheduleScan, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.clearTimeout(lateTimer);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleScan);
    };
  }, [containerRef, scanTables, routeKey, pageZoom]);

  const handleZoomChange = useCallback((anchor: ManagedTableAnchor, nextZoom: number) => {
    const style = anchor.tableEl.style as CSSStyleDeclaration & { zoom?: string };
    style.zoom = nextZoom === 100 ? '' : String(nextZoom / 100);
    setZoomMap(prev => ({
      ...prev,
      [anchor.id]: nextZoom,
    }));
  }, []);

  if (anchors.length === 0) return null;

  return (
    <div
      aria-hidden="false"
      className="pointer-events-none absolute inset-0 overflow-visible z-20 no-print"
    >
      {anchors.map(anchor => {
        const currentZoom = zoomMap[anchor.id] ?? 100;
        return (
          <div
            key={anchor.id}
            style={{ top: anchor.top, left: anchor.left }}
            className="pointer-events-auto absolute opacity-85 hover:opacity-100 focus-within:opacity-100 transition-opacity shadow-xs rounded-[var(--fiori-radius-sm)]"
          >
            <ZoomControlBar
              zoom={currentZoom}
              min={70}
              max={140}
              step={10}
              size="xs"
              label="بزرگ‌نمایی جدول"
              onChange={next => handleZoomChange(anchor, next)}
            />
          </div>
        );
      })}
    </div>
  );
};
