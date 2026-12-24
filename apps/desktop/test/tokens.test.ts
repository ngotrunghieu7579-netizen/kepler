import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROJECT_RAMPS } from "../../../packages/backend/src/types";
import { RAMP_NAMES, THEMED_TOKENS } from "../src/renderer/src/theme/tokens";

// Desktop design system and project workspace colour roles (2026-12-19).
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
  it("defaults to dark and keeps light text readable across surfaces", () => {
    expect(CSS).toMatch(/:root\s*\{\s*color-scheme:\s*dark/);
    const light = all.get(':root[data-theme="light"]') ?? {};
    for (const fg of ["text", "body", "text-secondary", "tertiary", "accent"]) {
      for (const bg of ["panel", "sheet", "side", "group", "selected", "settings-body"]) {
        expect(contrast(light[fg] ?? "", light[bg] ?? ""), `${fg} on ${bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });

  it("every token has a value", () => {
    for (const name of THEMED_TOKENS) expect(base[name], name).toBeTruthy();
  });

  it("keeps tighter corners on fixed panels and controls than on floating windows", () => {
    expect(
      ["window", "island", "well", "card", "button", "row", "small", "bar"].map(
        (role) => base[`radius-${role}`],
      ),
    ).toEqual(["16px", "12px", "8px", "10px", "7px", "6px", "4px", "2px"]);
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

  it("matches the dark workspace and its action, identity and development colours", () => {
    const spec: Record<string, string> = {
      void: "#000000",
      panel: "#0f0f0f",
      side: "#060606",
      sheet: "#181818",
      raised: "#212121",
      selected: "#282828",
      text: "#ededed",
      body: "#e5e5e5",
      "text-secondary": "#bcbcbc",
      tertiary: "#a2a2a2",
      muted: "#969696",
      hairline: "#303030",
      divider: "#202020",
      focus: "#ffffff",
      accent: "#8f99f2",
      "accent-strong": "#aab2fa",
      link: "#8f99f2",
      success: "#3fa267",
      primary: "#4f5bc9",
      "on-primary": "#ffffff",
      "workflow-active": "#d99a1c",
      "workflow-complete": "#5966d6",
      "dev-positive": "#3fa267",
      "dev-merged": "#9b78e0",
      "dev-negative": "#e65d62",
      sun: "#f3f3f3",
      "sun-bright": "#dedede",
      "sun-mid": "#b6b6b6",
      "sun-limb": "#878787",
      "sun-edge": "#4e4e4e",
    };
    for (const [name, value] of Object.entries(spec)) expect(norm(base[name]), name).toBe(value);
    const icons: Record<string, string> = {
      "slate-blue": "#2f74c8",
      sage: "#3f8a3a",
      mauve: "#cc5a26",
      "steel-teal": "#1f8a72",
      "dusty-rose": "#cf3f46",
      iris: "#6a5acd",
      "deep-ocean": "#2f74c8",
      plum: "#bd3f74",
      moss: "#b97f10",
      glacier: "#7d7d85",
    };
    expect(Object.keys(icons).sort()).toEqual([...PROJECT_RAMPS].sort());
    for (const [ramp, icon] of Object.entries(icons)) {
      expect(base[`ramp-${ramp}-icon`]).toBe(icon);
      const [dark, mid, light] = ["dark", "mid", "light"].map((step) =>
        luminance(base[`ramp-${ramp}-${step}`] ?? ""),
      );
      expect(mid).toBeGreaterThan(dark ?? 1);
      expect(light).toBeGreaterThan(mid ?? 1);
    }
  });

  it("project colours reach 3:1 on the surfaces of both themes", () => {
    const light = { ...base, ...all.get(':root[data-theme="light"]') };
    for (const [theme, tokens] of [
      ["dark", base],
      ["light", light],
    ] as const) {
      for (const ramp of PROJECT_RAMPS) {
        for (const bg of ["side", "panel", "sheet", "group"]) {
          const ratio = contrast(tokens[`ramp-${ramp}-icon`] ?? "", tokens[bg] ?? "");
          expect(ratio, `${theme} ${ramp} on ${bg}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("text pairs reach 4.5:1, and muted (icons, large text) and the focus ring 3:1", () => {
    const pairs: [string, string, number][] = [
      ["text", "void", 4.5],
      ["tertiary", "selected", 4.5],
      ["selected-ring", "selected", 3],
      ["dev-positive", "panel", 4.5],
      ["dev-negative", "panel", 4.5],
      ["dev-merged", "panel", 4.5],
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
      ["on-primary", "primary-hover", 4.5],
      ["on-primary", "danger", 4.5],
      ["on-primary", "danger-hover", 4.5],
      ["workflow-complete", "panel", 3],
      ["workflow-active", "panel", 3],
      ["switch-off", "group", 3],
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

  it("the light theme's selected fill shows on its panels, and text on it stays readable", () => {
    const at = CSS.indexOf(':root[data-theme="light"]');
    const light = Object.fromEntries(
      [...CSS.slice(at, CSS.indexOf("}", at)).matchAll(/--([\w-]+):\s*(#[\da-f]{6});/g)].map(
        (m) => [m[1], m[2]],
      ),
    ) as Record<string, string>;
    for (const surface of ["panel", "sheet", "popover"])
      expect(contrast(light.raised ?? "", light[surface] ?? "")).toBeGreaterThan(1.15);
    for (const text of ["text", "text-secondary", "tertiary"])
      expect(contrast(light[text] ?? "", light.raised ?? "")).toBeGreaterThanOrEqual(4.5);
  });

  it("separates the canvas, panes, sheets, hover and selected surfaces", () => {
    const steps = ["void", "panel", "sheet", "raised", "selected"].map((n) =>
      luminance(base[n] ?? ""),
    );
    expect(steps[0]).toBe(0);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1] ?? 1);
  });

  it("limits colour to identity, controls and named states", () => {
    const exceptions =
      /^(brand-[a-z-]+|ramp-[a-z-]+-icon|dev-(positive|negative|merged)|accent(?:-strong|-line|-tint)?|primary(?:-hover)?|danger(?:-hover)?|workflow-(?:active|complete)|success|conflict-attention|failure(?:-text|-line|-fill)?)$/;
    for (const [name, value] of Object.entries(base)) {
      if (raw[name]?.startsWith("var(") || exceptions.test(name) || !/^#[0-9a-f]{6}$/i.test(value))
        continue;
      expect(new Set(rgb(value)).size, name).toBe(1);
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

  it("uses white focus and the readable accent for links", () => {
    expect(base.focus).toBe("#ffffff");
    expect(base.link).toBe(base.accent);
  });

  it("keeps legacy lighting stops ordered from bright to dark", () => {
    const stops = ["sun", "sun-bright", "sun-mid", "sun-limb", "sun-edge"].map((n) =>
      luminance(base[n] ?? ""),
    );
    for (let i = 1; i < stops.length; i++) expect(stops[i]).toBeLessThan(stops[i - 1] ?? 0);
  });

  it("keeps no old Porcelain, Sky or project color tokens", () => {
    const names = [...all.values()].flatMap((r) => Object.keys(r));
    expect(
      names.filter((n) => /porcelain|sky|graphite|slate$|pebble|mist|^project-/.test(n)),
    ).toEqual([]);
  });
});
