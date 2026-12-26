// The audit harness: the only way an audit run starts the app. It always starts it on a sandbox
// (e2e/seed.ts): its own data folder, Claude's folders redirected to temporary paths, and a
// `claude` that is either missing or the audit's fake one. Nothing real is read or written.
//
// Run `pnpm build` first. The audit specs are kept out of `test:e2e`:
//   pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts <spec>
// KEPLER_AUDIT_SHOTS=<dir> is where screenshots go (default: test-results/audit-shots).
// KEPLER_AUDIT_EXE=<Kepler.exe> runs a packaged build (release\win-unpacked\Kepler.exe, or the
// installed one) instead of the build in `out/`.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import { makeSandbox, type Sandbox } from "../e2e/seed";

export const APP_DIR = resolve(__dirname, "..", "..");
export const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const FAKE_CLAUDE = join(__dirname, "fake-claude-app.mjs");
export const SHOTS = process.env.KEPLER_AUDIT_SHOTS || join(APP_DIR, "test-results", "audit-shots");

/** What the fake `claude` does (fake-claude-app.mjs). "missing": no `claude` on this PC. */
export type ClaudeMode =
  | "missing"
  | "ok"
  | "logged_out"
  | "auth_garbage"
  | "auth_hang"
  | "plugin_fail"
  | "plugin_slow"
  | "plugin_hang"
  | "old";

export interface LaunchOptions {
  /** A sandbox to start on again (a relaunch). Default: a new one. */
  box?: Sandbox;
  /** Show first-run setup: the sandbox's config.json has no `firstRunDone`. */
  firstRun?: boolean;
  /** The window's outer size. Default: the app's own 1180×760. */
  size?: { width: number; height: number };
  /** Windows' display scaling: 1, 1.25, 1.5, 2. */
  scale?: number;
  /** false: no WebGL, so the app falls back to the List. */
  webgl?: boolean;
  reducedMotion?: boolean;
  claude?: ClaudeMode;
  /**
   * Install the fake `claude` the way npm does: a `claude.cmd` shim in a folder with a space in
   * its name, wrapping a script under node_modules. KEPLER_CLAUDE_BIN names the shim.
   */
  shim?: boolean;
  /** Claude Desktop is "on this PC": its config file exists. */
  desktop?: boolean | string;
  /** Codex is "on this PC": its folder exists. */
  codex?: boolean;
  /** Other coding agents to put on this PC (their folder under KEPLER_AGENTS_HOME). */
  agents?: (keyof typeof AGENT_FOLDERS)[];
  env?: Record<string, string>;
}

export interface Running {
  app: ElectronApplication;
  page: Page;
  box: Sandbox;
  /** Console errors, page errors, and what the main process and the host wrote to stderr. */
  errors: string[];
  /** Everything the main process and the host printed. */
  output: string[];
  shot(name: string): Promise<string>;
  resize(width: number, height: number): Promise<void>;
  close(): Promise<void>;
}

/**
 * What says each other coding agent is on this PC, under KEPLER_AGENTS_HOME (connect/agents.ts): a
 * folder, or for Gemini CLI its settings file (~/.gemini alone is Antigravity's too), written empty.
 */
const AGENT_FOLDERS = {
  cursor: [".cursor"],
  copilot: [".copilot"],
  "gemini-cli": [".gemini", "settings.json"],
  antigravity: ["AppData", "Roaming", "Antigravity"],
  zed: ["AppData", "Roaming", "Zed"],
} as const;

/** A sandbox must never be the real data folder, whatever the caller passed. */
function assertSandboxed(env: Record<string, string>): void {
  const real = join(homedir(), "Kepler").toLowerCase();
  const data = (env.KEPLER_DATA_DIR ?? "").toLowerCase();
  if (!data || data === real || data.startsWith(`${real}\\`))
    throw new Error(`The audit refuses this data folder: ${env.KEPLER_DATA_DIR}`);
  for (const key of [
    "KEPLER_CLAUDE_HOME",
    "KEPLER_DESKTOP_CONFIG",
    "KEPLER_CODEX_HOME",
    "KEPLER_AGENTS_HOME",
    "KEPLER_CLAUDE_BIN",
  ])
    if (!env[key]?.trim()) throw new Error(`The audit refuses to start without ${key}.`);
}

/** npm's own `claude.cmd` (its layout), in a folder with a space, wrapping the fake as its script. */
function npmShim(root: string): string {
  const dir = join(root, "npm global");
  const script = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(FAKE_CLAUDE, script);
  const shim = join(dir, "claude.cmd");
  const lines = [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.mjs" %*',
    "",
  ];
  writeFileSync(shim, lines.join("\r\n"));
  return shim;
}

/** Chromium noise that isn't the app's. */
const IGNORED = [/frame-ancestors/];

export async function launch(options: LaunchOptions = {}): Promise<Running> {
  const box = options.box ?? makeSandbox();
  const env: Record<string, string> = { ...box.env, ...options.env };
  // Playwright sets FORCE_COLOR; with NO_COLOR also set, every Node child prints a warning to
  // stderr, which the app would never see from a person's own start of it.
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  if (options.firstRun && !options.box) writeFileSync(join(box.dataDir, "config.json"), "{}\n");
  if (options.claude && options.claude !== "missing") {
    env.KEPLER_CLAUDE_BIN = FAKE_CLAUDE;
    env.FAKE_CLAUDE_MODE = options.claude;
    env.FAKE_CLAUDE_LOG = join(box.root, "fake-claude.log");
    if (options.shim) env.KEPLER_CLAUDE_BIN = npmShim(box.root);
  }
  assertSandboxed(env);
  const desktopConfig = env.KEPLER_DESKTOP_CONFIG ?? "";
  const codexHome = env.KEPLER_CODEX_HOME ?? "";
  if (options.desktop) {
    mkdirSync(dirname(desktopConfig), { recursive: true });
    writeFileSync(desktopConfig, typeof options.desktop === "string" ? options.desktop : "{}\n");
  }
  if (options.codex) mkdirSync(codexHome, { recursive: true });
  // The other coding agents are on this PC when their folder is (connect/agents.ts).
  for (const agent of options.agents ?? []) {
    const path = join(env.KEPLER_AGENTS_HOME ?? "", ...AGENT_FOLDERS[agent]);
    if (path.endsWith(".json")) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "{}\n");
    } else mkdirSync(path, { recursive: true });
  }

  const flags = [
    // A window behind others must still paint, or screenshots lag a step behind.
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-background-timer-throttling",
  ];
  if (options.scale) flags.push(`--force-device-scale-factor=${options.scale}`);
  // --disable-3d-apis alone leaves WebGL working in this Electron (seen in a run): with no GPU
  // process and no software rasterizer there is nothing left to draw it.
  if (options.webgl === false)
    flags.push("--disable-3d-apis", "--disable-gpu", "--disable-software-rasterizer");
  const exe = process.env.KEPLER_AUDIT_EXE;
  const app = await _electron.launch({
    executablePath: exe || ELECTRON,
    args: exe ? flags : [...flags, APP_DIR],
    env,
  });

  const errors: string[] = [];
  const output: string[] = [];
  const child = app.process();
  child.stdout?.on("data", (d: Buffer) => output.push(String(d).trimEnd()));
  child.stderr?.on("data", (d: Buffer) => {
    const text = String(d).trimEnd();
    output.push(text);
    for (const line of text.split(/\r?\n/)) {
      // Chromium's own log lines ([pid:date:ERROR:file]) are kept apart from the app's.
      if (!line.trim() || /^\[\d+:\d+\/\d+\.\d+:/.test(line)) continue;
      errors.push(`stderr: ${line}`);
    }
  });

  const page = await app.firstWindow();
  // On top, as the dev checks keep it while capturing: a window behind others, or one a click
  // elsewhere sends back, gives stale or no screenshots.
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.fromId(1);
    win?.setAlwaysOnTop(true);
    win?.moveTop();
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (IGNORED.some((re) => re.test(text))) return;
    errors.push(`console: ${text} [${message.location().url}]`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  if (options.reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });

  const resize = async (width: number, height: number) => {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        const win = BrowserWindow.fromId(1);
        if (!win) return;
        if (win.isMaximized()) win.unmaximize();
        win.setSize(size.width, size.height);
        win.center();
      },
      { width, height },
    );
    await page.waitForTimeout(350);
  };
  if (options.size) await resize(options.size.width, options.size.height);

  mkdirSync(SHOTS, { recursive: true });
  return {
    app,
    page,
    box,
    errors,
    output,
    resize,
    shot: async (name) => {
      const file = join(SHOTS, `${name}.png`);
      // A minimised window paints nothing, so its screenshot waits out its timeout. Only something
      // outside the app minimises it (a person at the PC, another program): put it back, and say
      // so in the output, so a step that follows such a moment is read with that in mind.
      const restored = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.fromId(1);
        if (!win?.isMinimized()) return false;
        win.restore();
        win.moveTop();
        return true;
      });
      if (restored) {
        output.push(`[audit] the window was minimised from outside before "${name}"; restored`);
        await page.waitForTimeout(500);
      }
      await page.screenshot({ path: file });
      return file;
    },
    close: async () => {
      await app.close().catch(() => {});
    },
  };
}

/** The sizes of matrix C. The first is the window's minimum. */
export const SIZES = [
  { name: "820x560", width: 820, height: 560 },
  { name: "1024x640", width: 1024, height: 640 },
  { name: "1180x760", width: 1180, height: 760 },
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1920x1080", width: 1920, height: 1080 },
] as const;

/** Elements wider than the window or reaching outside it: clipped, overlapping or scrolling sideways. */
export async function overflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    if (document.documentElement.scrollWidth > vw + 1)
      out.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
    const name = (el: Element) => {
      const cls = typeof el.className === "string" ? el.className.split(" ")[0] : "";
      const label = el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || "";
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""} "${label}"`;
    };
    for (const el of document.querySelectorAll("button, a, input, textarea, select, [role]")) {
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // Inside a scroller a control out of view is reachable; outside the window it is not.
      let scrolls = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (/(auto|scroll)/.test(`${o.overflowX}${o.overflowY}`)) {
          scrolls = true;
          break;
        }
      }
      if (scrolls) continue;
      if (r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1 || r.top < -1)
        out.push(
          `outside the window: ${name(el)} [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}] in ${vw}x${vh}`,
        );
    }
    return out;
  });
}
