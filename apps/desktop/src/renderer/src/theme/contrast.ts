/**
 * Interface contrast (Agreed 2026-12-17): the spread between black and white, as on a
 * screen's contrast control. The slider runs 0% to 150%: 0% is tokens.css as written (pure black),
 * 150% doubles the spread. Every neutral moves away from a mid grey in perceptual lightness, so
 * darks go toward black and lights toward white; nothing is ever lifted toward grey. The accent,
 * the sun and the project ramps keep their colours. Overrides go on the root element's inline
 * style, so tokens.css stays the source.
 */
import { useSyncExternalStore } from "react";

const KEY = "kepler.contrast.v3";
export const CONTRAST_MIN = 0;
export const CONTRAST_MAX = 150;
export const CONTRAST_DEFAULT = 0;

/** Neutral darks: the void, surfaces, lines, and the label on a white button. */
const DARKS = [
  "void",
  "galaxy-void",
  "chrome",
  "well",
  "panel",
  "sheet",
  "popover",
  "lifted",
  "raised",
  "divider",
  "hairline",
  "line-strong",
  "no-project-dark",
  "on-primary",
];
/** Neutral lights: text, the focus ring and the white controls. */
const LIGHTS = [
  "text",
  "body",
  "text-secondary",
  "tertiary",
  "muted",
  "focus",
  "primary",
  "primary-hover",
  "success",
];
/** White tints: their alpha follows the spread (written as #rrggbbaa). */
const TINTS = ["selected", "selected-ring", "tint-1", "tint-2", "ring", "ring-on", "success-tint"];
/** The grey everything meets at 0%, in perceptual lightness. */
const PIVOT = 0.5;
/** Text's least step above the sheets, in perceptual lightness. */
const TEXT_STEP = 0.15;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** Perceptual lightness of one sRGB byte (cube root of linear light, as OKLab L for greys). */
const lightness = (byte: number) => Math.cbrt(toLinear(byte / 255));
const toByte = (l: number) => Math.round(toSrgb(clamp(l) ** 3) * 255);
const spread = (l: number, k: number) => clamp(PIVOT + (l - PIVOT) * k);

function parse(value: string): { rgb: number[]; a: number } | null {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = Number.parseInt(hex[1] ?? "0", 16);
    return { rgb: [n >> 16, (n >> 8) & 255, n & 255], a: 1 };
  }
  const fn = value.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const parts = (fn[1] ?? "")
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    return { rgb: parts.slice(0, 3), a: parts[3] ?? 1 };
  }
  return null;
}

const hexOf = (rgb: number[]) =>
  `#${rgb.map((c) => clamp(c, 0, 255).toString(16).padStart(2, "0")).join("")}`;

export function applyContrast(percent: number) {
  const root = document.documentElement;
  for (const name of [...DARKS, ...LIGHTS, ...TINTS]) root.style.removeProperty(`--${name}`);
  if (percent === CONTRAST_DEFAULT) return;
  // 0% is tokens.css as written; 150% doubles the spread. Nothing goes below the pure-black look.
  const k = 1 + percent / CONTRAST_MAX;
  const css = getComputedStyle(root);
  const base = (name: string) => parse(css.getPropertyValue(`--${name}`).trim());
  const set = (name: string, rgb: number[]) => root.style.setProperty(`--${name}`, hexOf(rgb));

  for (const name of DARKS) {
    const c = base(name);
    if (c)
      set(
        name,
        c.rgb.map((v) => toByte(spread(lightness(v), k))),
      );
  }
  const sheet = base("sheet");
  const floor = sheet ? spread(lightness(sheet.rgb[1] ?? 0), k) + TEXT_STEP : 0;
  for (const name of LIGHTS) {
    const c = base(name);
    if (c)
      set(
        name,
        c.rgb.map((v) => toByte(Math.max(spread(lightness(v), k), floor))),
      );
  }
  for (const name of TINTS) {
    const c = base(name);
    if (c) set(name, [...c.rgb, Math.round(clamp(c.a * k) * 255)]);
  }
}

let current = load();
const listeners = new Set<() => void>();

function load(): number {
  const raw = globalThis.localStorage?.getItem(KEY);
  const n = raw == null ? Number.NaN : Number(raw);
  return Number.isFinite(n) && n >= CONTRAST_MIN && n <= CONTRAST_MAX ? n : CONTRAST_DEFAULT;
}

export const contrast = {
  get: () => current,
  set(percent: number) {
    current = clamp(Math.round(percent), CONTRAST_MIN, CONTRAST_MAX);
    globalThis.localStorage?.setItem(KEY, String(current));
    applyContrast(current);
    for (const l of listeners) l();
  },
  init() {
    applyContrast(current);
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export const useContrast = () => useSyncExternalStore(contrast.subscribe, contrast.get);
