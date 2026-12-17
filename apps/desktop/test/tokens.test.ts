import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROJECT_RAMPS } from "../../../packages/backend/src/types";
import { RAMP_NAMES, THEMED_TOKENS } from "../src/renderer/src/theme/tokens";

// Space spec §10.2 and §10.3 are the source of truth for every value in tokens.css.
const CSS = readFileSync(
  fileURLToPath(new URL("../src/renderer/src/tokens.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

type Tokens = Record<string, string>;

/** The declarations of every rule, keyed by its selector. Handles one level of @media. */
function rules(css: string): Map<string, Tokens> {
  const found = new Map<string, Tokens>();
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations: Tokens = {};
    for (const [, name, value] of (body ?? "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      declarations[(name ?? "").slice(2)] = (value ?? "").replace(/\s+/g, " ").trim();
    }
    found.set((selector ?? "").replace(/\s+/g, " ").trim(), declarations);
  }
  return found;
}

const all = rules(CSS);
const raw = all.get(":root") ?? {};

/** A token's value with any `var(--other)` it is only an alias for resolved. */
const resolve = (value: string): string => {
  const alias = /^var\(--([\w-]+)\)$/.exec(value);
  return alias ? resolve(raw[alias[1] ?? ""] ?? "") : value;
};
const base: Tokens = Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, resolve(v)]));

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast. Only opaque hex pairs: text tokens are all opaque (rgba tokens are not text). */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const norm = (value: string | undefined): string | undefined =>
  value?.toLowerCase().replace(/\s+/g, "");

describe("tokens.css", () => {
  it("is dark only: one :root block, no theme or color-scheme variants", () => {
    expect([...all.keys()]).toEqual([":root"]);
    expect(CSS).not.toMatch(/prefers-color-scheme|data-theme/);
    expect(CSS).toMatch(/color-scheme:\s*dark/);
  });

  it("every token has a value", () => {
    for (const name of THEMED_TOKENS) expect(base[name], name).toBeTruthy();
  });

  it("keeps tighter corners on fixed panels and controls than on floating windows", () => {
    expect(
      ["window", "island", "well", "card", "button", "row", "small", "bar"].map(
        (role) => base[`radius-${role}`],
      ),
    ).toEqual(["6px", "6px", "4px", "4px", "3px", "2px", "2px", "1px"]);
    expect(base["recess-focus"]).toBe(base["ring-field"]);
  });

  it("has a dark, mid and light value for each of the ten ramps", () => {
    expect(RAMP_NAMES).toEqual(PROJECT_RAMPS);
    for (const ramp of PROJECT_RAMPS) {
      for (const step of ["dark", "mid", "light"]) {
        expect(base[`ramp-${ramp}-${step}`], `ramp-${ramp}-${step}`).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it("values match the space spec", () => {
    const spec: Record<string, string> = {
      void: "#000000",
      sheet: "#0A0A0A",
      panel: "#050505",
      raised: "#1A1A1A",
      text: "#F5F5F5",
      body: "#E5E5E5",
      "text-secondary": "#C4C4C4",
      tertiary: "#A1A1A1",
      muted: "#7C7C7C",
      hairline: "#262626",
      divider: "#1A1A1A",
      focus: "#F5F5F5",
      accent: "#99ADF7",
      "accent-strong": "#BBCBFF",
      link: "#99ADF7",
      success: "#C4C4C4",
      primary: "#F5F5F5",
      "on-primary": "#000000",
      sun: "#FFF3D6",
      "sun-bright": "#FFDC8E",
      "sun-mid": "#F5AE4C",
      "sun-limb": "#D7792A",
      "sun-edge": "#8E4114",
    };
    for (const [name, value] of Object.entries(spec)) {
      expect(norm(base[name]), name).toBe(norm(value));
    }

    const ramps: Record<string, [string, string, string]> = {
      "slate-blue": ["#2B3542", "#5E7187", "#B9C4CF"],
      sage: ["#2C3A33", "#62786B", "#BCC9C0"],
      mauve: ["#3A2F3E", "#75657D", "#C9BFCE"],
      "steel-teal": ["#233A3E", "#557A80", "#B5CACD"],
      "dusty-rose": ["#3E2C31", "#84626B", "#D3BFC4"],
      iris: ["#2E2F45", "#686A93", "#C2C3DA"],
      "deep-ocean": ["#14263A", "#3E6A8E", "#A9C6DD"],
      plum: ["#2E1F33", "#6E4E78", "#C9B3D0"],
      moss: ["#252E1F", "#5C7048", "#BCC9AC"],
      glacier: ["#1C3236", "#5E9AA3", "#C3E2E6"],
    };
    expect(Object.keys(ramps).sort()).toEqual([...PROJECT_RAMPS].sort());
    for (const [ramp, [d, m, l]] of Object.entries(ramps)) {
      expect(norm(base[`ramp-${ramp}-dark`])).toBe(norm(d));
      expect(norm(base[`ramp-${ramp}-mid`])).toBe(norm(m));
      expect(norm(base[`ramp-${ramp}-light`])).toBe(norm(l));
    }
  });

  it("text pairs reach 4.5:1, and muted (icons, large text) and the focus ring 3:1", () => {
    const pairs: [string, string, number][] = [
      ["text", "void", 4.5],
      ["text", "sheet", 4.5],
      ["text", "raised", 4.5],
      ["text-secondary", "sheet", 4.5],
      ["text-secondary", "raised", 4.5],
      ["text-secondary", "popover", 4.5],
      ["body", "panel", 4.5],
      ["tertiary", "sheet", 4.5],
      ["tertiary", "popover", 4.5],
      ["conflict-attention", "conflict-surface", 4.5],
      ["conflict-confirmed", "panel", 4.5],
      ["conflict-attention", "panel", 4.5],
      ["handoff-green", "raised", 4.5],
      ["handoff-purple", "raised", 4.5],
      ["failure-text", "failure-fill", 4.5],
      ["link", "sheet", 4.5],
      ["link", "panel", 4.5],
      ["accent-strong", "raised", 4.5],
      ["accent", "popover", 4.5],
      ["success", "sheet", 3],
      ["on-primary", "primary", 4.5],
      ["muted", "sheet", 3],
      ["muted", "raised", 3],
      ["focus", "void", 3],
      ["focus", "sheet", 3],
      ["focus", "raised", 3],
    ];
    for (const [fg, bg, min] of pairs) {
      const ratio = contrast(base[fg] ?? "", base[bg] ?? "");
      expect(ratio, `${fg} on ${bg} is ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(min);
    }
  });

  it("the void is near-black and every surface steps up from it", () => {
    const steps = ["void", "sheet", "raised"].map((n) => luminance(base[n] ?? ""));
    expect(steps[0]).toBeLessThan(0.005);
    expect(steps[1]).toBeGreaterThan(steps[0] ?? 1);
    expect(steps[2]).toBeGreaterThan(steps[1] ?? 1);
  });

  it("scene materials have restrained colour while chrome stays neutral outside PR and conflict states, the accent, failures and logo (greys may lean slightly blue)", () => {
    // brand-*: an agent's logo keeps its brand colour, as a logo only (Agreed 2026-12-14). The
    // agents' data colours (agent-*) are greys now, so they are checked like every other grey.
    const hued =
      /^(ramp-|sun|handoff-(green|purple)$|conflict-(attention|surface|outline|confirmed)$|failure|accent|link|about-me|no-project|brand-)/;
    for (const [name, value] of Object.entries(base)) {
      if (hued.test(name) || !/^#[0-9a-f]{6}$/i.test(value)) continue;
      const [r, g, b] = rgb(value);
      // The galaxy uses muted mineral and stellar ramps, including the dust lit by them.
      const material = /^galaxy-(?:star-|surface-|ember$|stone$|pearl$|fine$)/.test(name);
      expect(Math.max(r, g, b) - Math.min(r, g, b), `${name} ${value}`).toBeLessThanOrEqual(
        material ? 90 : 8,
      );
    }
    expect(Object.keys(base).filter((n) => /amber/.test(n))).toEqual([]);
    // The exception stays narrow: agent logos only, one token per brand (Agreed 2026-12-17).
    expect(Object.keys(base).filter((n) => n.startsWith("brand-"))).toEqual([
      "brand-claude",
      "brand-openai",
      "brand-cursor",
      "brand-copilot",
      "brand-gemini",
      "brand-antigravity",
      "brand-zed",
    ]);
    expect(Object.keys(base).filter((n) => n.startsWith("agent-"))).toEqual([
      "agent-claude-code",
      "agent-claude-desktop",
      "agent-codex",
      "agent-you",
    ]);
  });

  it("has one accent hue, cool and opposite the sun", () => {
    const hue = (hex: string): number => {
      const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    const accent = hue(base.accent ?? "");
    expect(Math.abs(hue(base["accent-strong"] ?? "") - accent)).toBeLessThan(6);
    // The sun's amber sits near 35°; the accent stays in the blue band, well away from it.
    expect(accent).toBeGreaterThan(200);
    expect(accent).toBeLessThan(260);
  });

  it("the sun is the only warm thing: its ramp runs from a pale core to a dark orange limb", () => {
    const stops = ["sun", "sun-bright", "sun-mid", "sun-limb", "sun-edge"].map(
      (n) => base[n] ?? "",
    );
    const lum = stops.map(luminance);
    for (let i = 1; i < lum.length; i++) expect(lum[i]).toBeLessThan(lum[i - 1] ?? 0);
    for (const hex of stops) {
      const [r, , b] = rgb(hex);
      expect(r - b, hex).toBeGreaterThan(30);
    }
  });

  it("keeps no old Porcelain, Sky or project color tokens", () => {
    const names = [...all.values()].flatMap((r) => Object.keys(r));
    expect(
      names.filter((n) => /porcelain|sky|graphite|slate$|pebble|mist|^project-/.test(n)),
    ).toEqual([]);
  });
});
