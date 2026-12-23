import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";

/**
 * Sizes the person set by dragging an edge: the reading panel, the stage's sheet, the Settings
 * window and the split panes inside them. Each is kept per key in localStorage, so it comes back
 * after a restart. `null` means "the default size", which the surface's own CSS gives.
 *
 * A stored size is only a wish: it was set on some other window, maybe a bigger screen. So every
 * reader fits it to the room there is now (`useStoredSize` with bounds, `fitSize`), and the
 * room is read again whenever the window changes size (`useWindowWidth`, `useElementWidth`).
 */
const PREFIX = "kepler.size.";

/** Whether a pane is shown, kept beside its size. Only the choice away from "shown" is stored. */
const CLOSED = "kepler.closed.";

/** No surface is ever this wide: a larger stored value is damage, not a size. */
const LARGEST = 8192;

export function readSize(key: string): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    if (raw === null || raw === undefined) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n <= LARGEST ? Math.round(n) : null;
  } catch {
    return null;
  }
}

export function writeSize(key: string, value: number | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(PREFIX + key);
    else globalThis.localStorage?.setItem(PREFIX + key, String(Math.round(value)));
  } catch {
    // Storage may be full or off; the size still holds for this run.
  }
}

/** Keeps `value` within [min, max]; a max under the min yields the min. */
export function clampSize(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(value, Math.max(min, max))));
}

/**
 * Keeps `value` within [min, max] where the room wins: a max under the min yields the max. For
 * sizes whose max is what the window leaves, so a minimum never pushes something else off screen.
 */
export function fitSize(value: number, min: number, max: number): number {
  return Math.round(Math.max(0, Math.min(max, Math.max(min, value))));
}

const subscribeResize = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};
const windowWidth = () => window.innerWidth;

/** The window's width, read again on every resize. */
export function useWindowWidth(): number {
  return useSyncExternalStore(subscribeResize, windowWidth, windowWidth);
}

/**
 * An element's width as laid out, followed as it changes. Null until it has been measured (and
 * where nothing lays it out, as in tests).
 */
export function useElementWidth(el: HTMLElement | null): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => setWidth(el.clientWidth > 0 ? el.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return width;
}

/** One pane's remembered open state: shown until the person closes it, on every start after. */
export function useStoredOpen(key: string) {
  const [open, setOpen] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(CLOSED + key) !== "1";
    } catch {
      return true;
    }
  });
  const set = useCallback(
    (next: boolean) => {
      try {
        if (next) globalThis.localStorage?.removeItem(CLOSED + key);
        else globalThis.localStorage?.setItem(CLOSED + key, "1");
      } catch {
        // Storage may be full or off; the choice still holds for this run.
      }
      setOpen(next);
    },
    [key],
  );
  return [open, set] as const;
}

/**
 * One remembered size. Returns the stored size (or null for the default), a setter that stores
 * what it is given, and a reset back to the default. With `bounds`, the stored size comes back
 * fitted to them (`fitSize`): pass a max that follows the room, so it is fitted again on resize.
 */
export function useStoredSize(key: string, bounds?: { min: number; max: number }) {
  const [state, setState] = useState(() => ({ key, value: readSize(key) }));
  // A different key (the sheet changed size class) reads its own stored size.
  let current = state;
  if (state.key !== key) {
    current = { key, value: readSize(key) };
    setState(current);
  }
  const set = useCallback(
    (value: number | null) => {
      writeSize(key, value);
      setState({ key, value });
    },
    [key],
  );
  const reset = useCallback(() => set(null), [set]);
  const value =
    current.value !== null && bounds
      ? fitSize(current.value, bounds.min, bounds.max)
      : current.value;
  return [value, set, reset] as const;
}
