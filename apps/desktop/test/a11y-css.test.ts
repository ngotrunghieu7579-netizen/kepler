import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Area 6 (visual rules and accessibility): checks over the renderer's stylesheets and token values.
// Never a token value; only which token a rule uses.
const SRC = fileURLToPath(new URL("../src/renderer/src", import.meta.url));

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return path.endsWith(".css") ? [path] : [];
  });
}

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const files = cssFiles(SRC).map((path) => ({
  name: relative(SRC, path).replaceAll("\\", "/"),
  css: strip(readFileSync(path, "utf8")),
}));

type Rule = { file: string; selector: string; body: string };

/** Every rule with a body, at any depth of @media nesting (the innermost block only). */
function rulesOf(): Rule[] {
  const out: Rule[] = [];
  for (const { name, css } of files) {
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      out.push({
        file: name,
        selector: (selector ?? "").replace(/\s+/g, " ").trim(),
        body: body ?? "",
      });
    }
  }
  return out;
}
const RULES = rulesOf();

/** A visible focus state a rule draws: the 2px --focus outline (buttons, tabs, chips), or the quiet
 *  text-field ring, a 1px box-shadow in --focus-field (inputs and textareas; see base.css). */
const FOCUS_OUTLINE = /outline:\s*2px solid var\(--focus\)/;
const FIELD_RING = /box-shadow:[^;]*var\(--(?:focus-field|ring-field|recess-focus)\)/;
const hasField = (file: string, selector: RegExp) =>
  RULES.some((r) => r.file === file && selector.test(r.selector) && FIELD_RING.test(r.body));
const hasFocusState = (body: string) => FOCUS_OUTLINE.test(body) || FIELD_RING.test(body);

// ---- Token values -> contrast -------------------------------------------------------------
const tokensCss = files.find((f) => f.name === "tokens.css")?.css ?? "";
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokensCss);
  if (!m) throw new Error(`no opaque token --${name}`);
  return m[1] as string;
};
const channels = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** A white-at-alpha tint (the selected row's) over a surface, as an opaque hex. */
const tint = (surface: string, alpha: number) =>
  `#${channels(surface)
    .map((c) => Math.round(c + (255 - c) * alpha))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;

const SURFACES = ["void", "sheet", "panel", "raised", "popover"] as const;

describe("text contrast (WCAG 1.4.3)", () => {
  it("--tertiary, the quietest text token, is 4.5:1 on every surface and the selected tint", () => {
    for (const s of SURFACES) {
      expect(contrast(token("tertiary"), token(s)), `tertiary on ${s}`).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(token("tertiary"), tint(token(s), 0.07)),
        `tertiary on selected ${s}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("--muted is 3:1 on every surface, so it can carry icons and scrollbar thumbs", () => {
    for (const s of SURFACES) {
      expect(contrast(token("muted"), token(s)), `muted on ${s}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("no text or placeholder uses --muted (icons, disabled controls and decorations may)", () => {
    // Selectors whose `color: var(--muted)` colours an icon only (their text has its own colour).
    const ICON_ONLY = /(^|[ ,>])(\.search|\.field|\.chevron|\.memory svg|[\w.]* svg)(:|$| |,)/;
    const offenders = RULES.filter(({ body }) => /(^|[;\s])color:\s*var\(--muted\)/.test(body))
      .filter(({ selector }) => !/:disabled|\[disabled\]|\[aria-disabled/.test(selector))
      .filter(({ selector }) => !ICON_ONLY.test(selector))
      .map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it("scrollbar thumbs use --muted, as base.css says, not a hairline", () => {
    const offenders = RULES.filter(({ body }) =>
      /scrollbar-color:\s*var\(--(hairline|line-strong|divider)\)/.test(body),
    ).map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe("edges and weights (visual rules)", () => {
  it("no dashed or dotted edge: borders are solid 1px hairlines", () => {
    const offenders = RULES.filter(({ body }) =>
      /border[\w-]*:[^;]*\b(dashed|dotted)\b/.test(body),
    ).map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it("font weights are the ones bundled for Geist (400, 500, 600, 700)", () => {
    const offenders: string[] = [];
    for (const { file, selector, body } of RULES) {
      for (const [, w] of body.matchAll(/font-weight:\s*(\d+)/g)) {
        if (![400, 500, 600, 700].includes(Number(w))) offenders.push(`${file}: ${selector} ${w}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("focus is always visible", () => {
  it("no rule removes the outline on :focus-visible, :focus or a bare element without a ring", () => {
    // An outline removed is allowed only where the same rule or a sibling rule for the same
    // selector draws a replacement outline, or for programmatic-focus containers (tabindex -1).
    const ALLOWED = new Set([
      // Landing places the code focuses on open; the heading or the sheet says where you are.
      "first-run/FirstRun.module.css: .title:focus-visible",
      "tour/Tour.module.css: .title:focus-visible",
      "sheets/SheetFrame.module.css: .sheet:focus-visible",
      "panel/ReadingPanel.module.css: .panel:focus",
      "sheets/settings/settings.module.css: .heading:focus:not(:focus-visible)",
      // Connect to Claude's section (tabindex -1): holds focus when the control that had it went
      // away; .connect:focus-visible draws the ring, a click on its plain text gets none.
      "sheets/settings/settings.module.css: .connect:focus:not(:focus-visible)",
      // The ring is drawn by a rule on the parent (:has) or on the selected row; checked below.
      "sheets/MemoryBrowser.module.css: .box",
      "sheets/SessionsSheet.module.css: .list:focus-visible",
      // The project page's bars: the ring is drawn round the stack inside (.bar:focus-visible .stack).
      "sheets/project/tabs.module.css: .bar:focus-visible",
      // Ctrl+K search box (2026-12-13): the owner wants no frame; the caret and the open palette show focus.
      "palette/Palette.module.css: .input",
      "palette/Palette.module.css: .input:focus-visible",
    ]);
    const offenders = RULES.filter(({ body }) => /outline:\s*(none|0)\s*(;|$)/.test(body)).filter(
      ({ file, selector, body }) => {
        if (ALLOWED.has(`${file}: ${selector}`)) return false;
        // An inner input whose ring is drawn on the wrapper by :focus-within.
        if (/(^|\s)\.(input|search input|field input)\b/.test(selector)) {
          return !RULES.some(
            (r) => r.file === file && /:focus-within/.test(r.selector) && hasFocusState(r.body),
          );
        }
        // A replacement outline in the same rule, later (outline: 2px ...), counts.
        return !hasFocusState(body);
      },
    );
    expect(offenders.map(({ file, selector }) => `${file}: ${selector}`)).toEqual([]);
  });

  it("the replacements named above exist", () => {
    const has = (file: string, selector: RegExp) =>
      RULES.some(
        (r) => r.file === file && selector.test(r.selector) && /outline:\s*2px solid/.test(r.body),
      );
    expect(has("sheets/MemoryBrowser.module.css", /\.list:has\(\.box:focus-visible\)/)).toBe(true);
    expect(has("sheets/MemoryBrowser.module.css", /\.read:focus-visible/)).toBe(true);
    expect(has("sheets/MemoryBrowser.module.css", /\.search:focus-within/)).toBe(true);
    expect(has("panel/MoreMenu.module.css", /\.item:focus-visible/)).toBe(true);
    expect(has("space/MoonMenu.module.css", /\.item:focus-visible/)).toBe(true);
    expect(has("sheets/project/tabs.module.css", /\.bar:focus-visible \.stack/)).toBe(true);
    expect(has("shell/Rail.module.css", /\.button:focus-visible$/)).toBe(true);
    expect(has("components/ResizeHandle.module.css", /\.handle:focus-visible$/)).toBe(true);
  });

  it("a text field in focus shows a quiet 1px --focus-field ring, never the white 2px frame", () => {
    // Text fields always match :focus-visible, even on a click: a white offset frame there is noise.
    expect(hasField("base.css", /textarea/)).toBe(true);
    expect(hasField("components/controls.module.css", /^\.field:focus-visible$/)).toBe(true);
    expect(hasField("panel/MemoryEditor.module.css", /\.title:focus-visible/)).toBe(true);
    expect(hasField("panel/MemoryEditor.module.css", /\.body:focus-visible/)).toBe(true);
    expect(hasField("panel/MemoryPicker.module.css", /\.field:focus-within/)).toBe(true);
    expect(hasField("panel/MoreMenu.module.css", /\.combined:focus-visible/)).toBe(true);
    expect(hasField("sheets/MemoryBrowser.module.css", /\.search:focus-within/)).toBe(true);
    expect(hasField("sheets/NewMemoryPage.module.css", /^\.title:focus-visible$/)).toBe(true);
    expect(hasField("sheets/NewMemoryPage.module.css", /^\.body:focus-visible$/)).toBe(true);
    expect(hasField("sheets/ProjectsSheet.module.css", /\.nameField:focus-visible/)).toBe(true);
    expect(hasField("sheets/SessionsSheet.module.css", /\.search:focus-within/)).toBe(true);
    expect(hasField("sheets/docs/DocEditor.module.css", /\.text:focus-visible/)).toBe(true);
    expect(hasField("sheets/project/tabs.module.css", /\.searchField:focus-visible/)).toBe(true);
    expect(hasField("sheets/sessions/ReadingPane.module.css", /\.field:focus-within/)).toBe(true);
    // The token is the Periwinkle line, and the ring is inset: no offset, it follows the field's corners.
    expect(tokensCss).toMatch(/--focus-field:\s*var\(--accent-line\)/);
    // Nothing draws the white frame on a text-entry selector any more.
    const offenders = RULES.filter(
      ({ selector, body }) =>
        FOCUS_OUTLINE.test(body) &&
        /(textarea|\binput\b|\[contenteditable)/.test(selector) &&
        !/type="(checkbox|radio|range)"|:has\(|[+~]/.test(selector),
    ).map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it("a field's focus ring is an outline again in forced colours (box-shadow disappears there)", () => {
    const forcedHas = (file: string, selector: string) => {
      const css = files.find((f) => f.name === file)?.css ?? "";
      const at = css.indexOf("@media (forced-colors: active)");
      const block = at < 0 ? "" : css.slice(at);
      return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(
        ([, sel, body]) =>
          (sel ?? "").includes(selector) && /outline:\s*2px solid Highlight/.test(body ?? ""),
      );
    };
    for (const [file, selector] of [
      ["base.css", "textarea"],
      ["components/controls.module.css", ".field:focus-visible"],
      ["panel/MemoryEditor.module.css", ".title:focus-visible"],
      ["panel/MemoryPicker.module.css", ".field:focus-within"],
      ["panel/MoreMenu.module.css", ".combined:focus-visible"],
      ["sheets/MemoryBrowser.module.css", ".search:focus-within"],
      ["sheets/NewMemoryPage.module.css", ".body:focus-visible"],
      ["sheets/ProjectsSheet.module.css", ".nameField:focus-visible"],
      ["sheets/SessionsSheet.module.css", ".search:focus-within"],
      ["sheets/docs/DocEditor.module.css", ".text:focus-visible"],
      ["sheets/project/tabs.module.css", ".searchField:focus-visible"],
      ["sheets/sessions/ReadingPane.module.css", ".field:focus-within"],
    ] as const) {
      expect(forcedHas(file, selector), `${file}: ${selector}`).toBe(true);
    }
  });

  it("no focus ring is a box-shadow (it would vanish in forced colours)", () => {
    const offenders = RULES.filter(
      ({ selector, body }) =>
        /:focus-visible|:focus-within/.test(selector) &&
        /box-shadow:[^;]*var\(--focus\)/.test(body),
    ).map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe("state is never colour alone", () => {
  it("a selected tint always comes with the full selected ring, and is never the accent", () => {
    const offenders = RULES.filter(({ body }) => /background:\s*var\(--selected\)/.test(body))
      .filter(({ body }) => !/box-shadow:[^;]*var\(--selected-ring\)/.test(body))
      .map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });

  it("a selected or current row is not drawn in the accent (Settings index)", () => {
    const offenders = RULES.filter(({ selector }) =>
      /aria-current|aria-selected|:checked/.test(selector),
    )
      .filter(({ file }) => !file.startsWith("palette/")) // the palette's active result may be accent
      .filter(({ body }) => /--accent/.test(body))
      .map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe("motion goes through the tokens (Windows' animation effects off stills it)", () => {
  it("no transition or animation has a literal duration or its own easing keyword", () => {
    const offenders: string[] = [];
    for (const { file, selector, body } of RULES) {
      for (const [, prop, value] of body.matchAll(
        /(?:^|[;\s])(transition|animation)\s*:([^;]+)/g,
      )) {
        const bare = (value ?? "").replace(/var\([^)]*\)/g, "VAR");
        const hasToken = /var\(--dur/.test(value ?? "");
        const literal = [...bare.matchAll(/\b\d+(?:\.\d+)?ms\b/g)].length;
        // A literal after a token duration is a start delay, which moves nothing.
        if (literal > (hasToken ? 1 : 0)) offenders.push(`${file}: ${selector} ${prop}`);
        if (/\b(ease|ease-in|ease-out|ease-in-out|linear)\b/.test(bare))
          offenders.push(`${file}: ${selector} ${prop} (easing)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no transform scales by a literal: scales go through --pop-scale, --press-scale or --motion", () => {
    const offenders = RULES.filter(({ body }) =>
      /(?:^|[;\s])(transform|scale)\s*:[^;]*\bscale\(\s*[\d.]/.test(body),
    ).map(({ file, selector }) => `${file}: ${selector}`);
    expect(offenders).toEqual([]);
  });
});

describe("forced colours (Windows' contrast themes)", () => {
  it("every stylesheet that draws an edge or a selected state with box-shadow redraws it as an outline", () => {
    const missing = new Set<string>();
    for (const { file, selector, body } of RULES) {
      if (/:hover/.test(selector)) continue;
      const shadow = /(?:^|[;\s])box-shadow:\s*([^;]+)/.exec(body)?.[1] ?? "";
      const drawsEdge =
        /elevation-|--ring-hairline|--selected-ring|--accent-line|--rail-line/.test(shadow) ||
        /^inset 0 0 0 1px var\(--(hairline|line-strong|failure-line)\)$/.test(shadow.trim());
      if (!drawsEdge) continue;
      const css = files.find((f) => f.name === file)?.css ?? "";
      const media = css.slice(css.indexOf("@media (forced-colors: active)"));
      // The selector's own class must appear inside the media block.
      const cls = /\.[\w-]+/.exec(selector)?.[0] ?? selector;
      if (!media.startsWith("@media") || !media.includes(cls)) missing.add(`${file}: ${selector}`);
    }
    expect([...missing]).toEqual([]);
  });

  it("the status chip's marks, its open state and the workspace buttons keep their shapes", () => {
    const forced = (name: string) => {
      const css = files.find((f) => f.name === name)?.css ?? "";
      const at = css.indexOf("@media (forced-colors: active)");
      return at < 0 ? "" : css.slice(at);
    };
    const rule = (block: string, selector: RegExp) =>
      [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, sel]) =>
        selector.test(sel ?? ""),
      )?.[2] ?? "";
    const chip = forced("shell/StatusChip.module.css");
    // The hollow ring (waiting) and the arc (running) are box-shadow and border: a border keeps them.
    expect(rule(chip, /^\s*\.mark\s*$/)).toMatch(/border:\s*1\.5px solid CanvasText/);
    // The failed dot is a background, which forced colours replace.
    expect(rule(chip, /^\s*\.failed\s*$/)).toMatch(/background:\s*CanvasText/);
    expect(rule(chip, /\.chip\[aria-expanded="true"\]/)).toMatch(/outline:\s*2px solid Highlight/);
    expect(rule(chip, /^\s*\.chip:not\(:focus-visible\)/)).toMatch(
      /outline:\s*1px solid ButtonText/,
    );
    const bar = forced("shell/TopBar.module.css");

    expect(rule(bar, /\.workspace button:not\(:focus-visible\)/)).toMatch(
      /outline:\s*1px solid ButtonText/,
    );
  });

  it("nothing outside @media (forced-colors: active) changes for it: the block only adds outlines and status shapes", () => {
    for (const { name, css } of files) {
      const at = css.indexOf("@media (forced-colors: active)");
      if (at < 0) continue;
      // Just this @media block, up to its matching brace: rules after it are not forced-colours rules.
      const open = css.indexOf("{", at);
      let depth = 0;
      let end = open;
      for (; end < css.length; end++) {
        if (css[end] === "{") depth++;
        else if (css[end] === "}" && --depth === 0) break;
      }
      const block = css.slice(open, end + 1);
      const props = [...block.matchAll(/\{([^{}]*)\}/g)].flatMap((m) =>
        [...(m[1] ?? "").matchAll(/([\w-]+)\s*:/g)].map((d) => d[1]),
      );
      const allowed = new Set(["outline", "outline-offset", "box-sizing", "border", "background"]);
      const odd = props.filter((p) => !allowed.has(p ?? ""));
      expect(
        odd,
        `${name}: forced-colours block uses only outline, border and shape properties`,
      ).toEqual([]);
    }
  });
});
