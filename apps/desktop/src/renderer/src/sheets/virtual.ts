// A fixed-row-height virtual list: the rows in view plus a little more are in the page, the
// rest is empty space of the right height. Hand-written (no library to pin or audit).
import { useCallback, useLayoutEffect, useState } from "react";

/** What a scroller of zero height (not laid out yet, or a test) is taken to show. */
const FALLBACK_VIEWPORT = 640;

export interface RowRange {
  /** The first row to draw. */
  start: number;
  /** One past the last row to draw. */
  end: number;
}

/** The rows to draw for a scroll position: those in view, plus `overscan` above and below. */
export function visibleRange(
  scrollTop: number,
  viewport: number,
  rowHeight: number,
  count: number,
  overscan: number,
): RowRange {
  // A browser keeps scrollTop inside the content; a stale value (the list just got shorter) is pulled back.
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, count * rowHeight - viewport));
  const first = Math.floor(top / rowHeight);
  const last = Math.ceil((top + viewport) / rowHeight);
  return {
    start: Math.max(0, Math.min(first - overscan, count)),
    end: Math.max(0, Math.min(last + overscan, count)),
  };
}

export interface VirtualRows extends RowRange {
  /** Put on the scroll container. */
  onScroll(): void;
  /** Where the full list ends, for the spacer inside the container. */
  totalHeight: number;
  /** Scrolls the least that brings the row fully into view. */
  reveal(index: number): void;
  /** How many rows fit, for Page Up and Page Down. */
  pageSize: number;
}

/**
 * Windows `count` rows of `rowHeight` px inside `scroller`. The element is held in state by the
 * caller (a callback ref), because it comes and goes: the list is replaced by a message and
 * back. Each new element is measured when it attaches.
 */
export function useVirtualRows(
  scroller: HTMLElement | null,
  count: number,
  rowHeight: number,
  overscan = 6,
): VirtualRows {
  // Only the first visible row is kept, not the pixel: scrolling re-renders once per row, not per pixel.
  const [view, setView] = useState({ first: 0, viewport: FALLBACK_VIEWPORT });

  const measure = useCallback(() => {
    const el = scroller;
    if (!el) return;
    const next = {
      first: Math.floor(Math.max(0, el.scrollTop) / rowHeight),
      viewport: el.clientHeight || FALLBACK_VIEWPORT,
    };
    setView((old) => (old.first === next.first && old.viewport === next.viewport ? old : next));
  }, [scroller, rowHeight]);

  useLayoutEffect(() => {
    measure();
    const el = scroller;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, scroller]);

  const reveal = useCallback(
    (index: number) => {
      const el = scroller;
      if (!el) return;
      const viewport = el.clientHeight || FALLBACK_VIEWPORT;
      const top = index * rowHeight;
      let scrollTop = el.scrollTop;
      if (top < scrollTop) scrollTop = top;
      else if (top + rowHeight > scrollTop + viewport) scrollTop = top + rowHeight - viewport;
      if (scrollTop === el.scrollTop) return;
      el.scrollTop = scrollTop;
      // The scroll event follows later; the window must be right in this render already.
      setView({ first: Math.floor(scrollTop / rowHeight), viewport });
    },
    [scroller, rowHeight],
  );

  return {
    ...visibleRange(view.first * rowHeight, view.viewport, rowHeight, count, overscan),
    onScroll: measure,
    totalHeight: count * rowHeight,
    reveal,
    pageSize: Math.max(1, Math.floor(view.viewport / rowHeight) - 1),
  };
}
