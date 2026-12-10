import { useCallback, useState } from "react";

/**
 * Sizes the person set by dragging an edge: the reading panel, the dock's sheet, the Settings
 * window and the split panes inside them. Each is kept per key in localStorage, so it comes back
 * after a restart. `null` means "the default size", which the surface's own CSS gives.
 */
const PREFIX = "kepler.size.";

export function readSize(key: string): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    if (raw === null || raw === undefined) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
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
 * One remembered size. Returns the stored size (or null for the default), a setter that stores
 * what it is given, and a reset back to the default.
 */
export function useStoredSize(key: string) {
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
  return [current.value, set, reset] as const;
}
