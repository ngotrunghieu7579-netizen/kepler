import { useSyncExternalStore } from "react";
import type { SystemColors } from "../../../shared/native";
import { watchPanels } from "../components/GlassPanel";
import { currentPlatform, shortcutHeld } from "../data/platform";
import { contrast } from "./contrast";
import { macColors } from "./mac-colors";

export const MIN_SCALE = 80;
export const MAX_SCALE = 150;
const key = "kepler.appearance.v1";
type Appearance = { theme: "dark" | "light" | "system"; scale: number; pointer: boolean };
let current: Appearance = { theme: "dark", scale: 100, pointer: true };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useAppearance = () => useSyncExternalStore(subscribe, () => current);

let systemColors: SystemColors | null = null;

function applySystemColors(colors: SystemColors | null) {
  if (!colors) return;
  systemColors = colors;
  const root = document.documentElement;
  const palette = macColors(colors, root.dataset.theme === "light" ? "light" : "dark");
  for (const [name, value] of Object.entries(palette)) root.style.setProperty(`--${name}`, value);
  root.dataset.systemColors = "";
}

function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme =
    current.theme === "system"
      ? matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark"
      : current.theme;
  root.dataset.pointer = String(current.pointer);
  contrast.init();
  applySystemColors(systemColors);
}

function apply() {
  window.kepler?.applyAppearance?.(current.theme, current.scale);
  if (!window.kepler?.applyAppearance)
    document.documentElement.style.zoom = String(current.scale / 100);
  applyTheme();
}

export function changeAppearance(patch: Partial<Appearance>) {
  const next = { ...current, ...patch };
  if (next.theme !== "light" && next.theme !== "system" && next.theme !== "dark") return;
  current = next;
  try {
    localStorage.setItem(key, JSON.stringify(current));
  } catch {
    /* Keep the session usable. */
  }
  apply();
  for (const listener of listeners) listener();
}

export function zoomBy(delta: number) {
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, current.scale + delta));
  if (scale !== current.scale) changeAppearance({ scale });
}

export function initAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (saved.theme === "light" || saved.theme === "system") current.theme = saved.theme;
    if (Number.isInteger(saved.scale) && saved.scale >= MIN_SCALE && saved.scale <= MAX_SCALE)
      current.scale = saved.scale;
    if (saved.pointer === false) current.pointer = false;
  } catch {
    /* Fall back to defaults. */
  }
  apply();
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", applyTheme);
  if (currentPlatform() === "darwin") {
    window.kepler?.onSystemColors?.(applySystemColors);
    void window.kepler
      ?.getSystemColors?.()
      .then((colors) => {
        if (!systemColors) applySystemColors(colors);
      })
      .catch(() => {
        /* Keep theme defaults if the native module is unavailable. */
      });
  }
  followZoom(window);
  watchPanels((view) => {
    followZoom(view);
    return () => {};
  });
}

/** Ctrl or Command with the wheel, +, - and 0 change the interface size, in every window. */
function followZoom(view: Window) {
  view.addEventListener(
    "wheel",
    (event) => {
      if (!shortcutHeld(event) || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      zoomBy(event.deltaY < 0 ? 10 : -10);
    },
    { capture: true, passive: false },
  );
  view.addEventListener(
    "keydown",
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (!["+", "=", "-", "0"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      zoomBy(event.key === "0" ? 100 - current.scale : event.key === "-" ? -10 : 10);
    },
    true,
  );
}
