// Matrix E: first-run setup in its four steps (Connect to Claude, Search by meaning, Import your
// Claude Code history when Claude Code is here, You're set up), walked for every branch the
// sandbox can make. Each step's accessibility tree (what a person and a screen reader get, with
// each button's state) goes to <shots>/first-run-<branch>.txt with a screenshot beside it. The run
// fails on errors in the console, the main process or the host, on a step that comes back, and
// on the fake's own error text reaching the window; the rest is there to be read.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { makeSandbox, type Sandbox } from "../e2e/seed";
import { type ClaudeMode, type LaunchOptions, launch, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

interface Branch {
  name: string;
  claude: ClaudeMode;
  options?: LaunchOptions;
  /** Tap Connect to Claude (or Reconnect) on the Connect step. */
  connect?: boolean;
  /** Then tap Connect Codex. */
  codex?: boolean;
  /** Take a capture while the run is still going. */
  midRun?: boolean;
  /** How long a run may take before the walk moves on (the back end's limit per command is 120 s). */
  runLimit?: number;
  /** Changes the sandbox before the app starts. */
  prepare?: (box: Sandbox) => void;
  /**
   * What the status chip must say after setup (null: no chip). Left out: only logged and checked
   * for raw text, as on branches that end in a failure the chip rightly names.
   */
  chip?: string | null;
}

/** Claude Code's folder in the sandbox (KEPLER_CLAUDE_HOME, which stays set). */
const claudeHome = (box: Sandbox) => box.env.KEPLER_CLAUDE_HOME ?? "";

const BRANCHES: Branch[] = [
  // Claude Code's folder is in the sandbox but not its program (fix round 1).
  { name: "no-claude-no-desktop", claude: "missing", chip: "Kepler can't find Claude Code" },
  {
    name: "no-claude-desktop-only",
    claude: "missing",
    options: { desktop: true },
    connect: true,
    chip: "Kepler can't find Claude Code",
  },
  { name: "all-good", claude: "ok", options: { desktop: true }, connect: true, chip: null },
  {
    name: "all-good-codex",
    claude: "ok",
    options: { desktop: true, codex: true },
    connect: true,
    codex: true,
  },
  { name: "logged-out", claude: "logged_out", options: { desktop: true }, connect: true },
  { name: "auth-garbage", claude: "auth_garbage", connect: true },
  { name: "auth-hang", claude: "auth_hang", connect: true },
  { name: "plugin-fail", claude: "plugin_fail", options: { desktop: true }, connect: true },
  {
    name: "plugin-slow",
    claude: "plugin_slow",
    options: { desktop: true },
    connect: true,
    midRun: true,
  },
  {
    name: "plugin-hang",
    claude: "plugin_hang",
    options: { desktop: true },
    connect: true,
    midRun: true,
    runLimit: 480_000,
  },
  { name: "old", claude: "old", options: { desktop: true }, connect: true },
  { name: "cmd-shim", claude: "ok", options: { desktop: true, shim: true }, connect: true },
  {
    // An old `claude mcp` entry from before the plugin: Connect takes it out through `claude mcp`.
    name: "old-mcp-entry",
    claude: "ok",
    options: { desktop: true },
    connect: true,
    prepare: (box) =>
      writeFileSync(
        join(claudeHome(box), ".claude.json"),
        JSON.stringify({
          mcpServers: {
            kepler: { type: "stdio", command: "node", args: [String.raw`C:\old\kepler.js`, "mcp"] },
          },
        }),
      ),
  },
  {
    // Claude Code isn't on this PC at all: no folder, no program. Only Claude Desktop.
    name: "desktop-only-no-claude-folder",
    claude: "missing",
    options: { desktop: true },
    connect: true,
    prepare: (box) => rmSync(claudeHome(box), { recursive: true, force: true }),
    chip: null,
  },
  {
    name: "desktop-config-broken",
    claude: "ok",
    options: { desktop: "{ this is not json" },
    connect: true,
  },
];

/** What the fake `claude` and the broken files say: none of it may reach the window. */
const RAW = [
  /plugins are broken today/i,
  /unknown command/i,
  /fake claude/i,
  /Welcome to Claude Code/i,
  /Expected property name/i,
  /position \d+/i,
  /EPERM|EBUSY|EACCES/,
  /Plan it again/i,
  /claude (mcp|plugin)/i,
];

async function stepText(r: Running, dialog: Locator): Promise<string> {
  const tree = await dialog.ariaSnapshot();
  const focus = await r.page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return "body";
    const name = el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 50) || "";
    return `${el.tagName.toLowerCase()} "${name}"`;
  });
  return `${tree}\n  focus: ${focus}`;
}

/**
 * Nothing in the dialog waits: no button is aria-disabled (a run, a check or a save going). The
 * tap's own wait is let start first.
 */
async function settled(dialog: Locator, timeout: number): Promise<boolean> {
  const waiting = dialog.locator('[aria-disabled="true"]');
  await expect(waiting.first())
    .toBeVisible({ timeout: 3_000 })
    .catch(() => {});
  return expect(waiting)
    .toHaveCount(0, { timeout })
    .then(() => true)
    .catch(() => false);
}

for (const branch of BRANCHES) {
  test(`first run: ${branch.name}`, async () => {
    let box: Sandbox | undefined;
    if (branch.prepare) {
      box = makeSandbox();
      writeFileSync(join(box.dataDir, "config.json"), "{}\n");
      branch.prepare(box);
    }
    run = await launch({ firstRun: true, claude: branch.claude, box, ...branch.options });
    const r = run;
    const dialog = r.page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const log: string[] = [];
    const seen = new Set<string>();
    const raw: string[] = [];
    /** Runs that hadn't ended when the walk gave up on them: a stuck run fails the branch. */
    const stuck: string[] = [];
    const rawIn = (label: string, text: string) => {
      for (const re of RAW) if (re.test(text)) raw.push(`${label}: ${re}`);
    };
    const record = async (label: string, shot: string) => {
      const text = await stepText(r, dialog);
      rawIn(label, text);
      log.push(`${label}\n${text}`);
      await r.shot(shot);
    };

    for (let i = 0; i < 8; i++) {
      if (!(await dialog.isVisible())) break;
      const title = ((await dialog.getByRole("heading", { level: 1 }).textContent()) ?? "").trim();
      if (seen.has(title)) throw new Error(`Stuck on "${title}"`);
      seen.add(title);
      // Let the step's checks answer: on Connect, the status read and the sign-in check (8 s).
      if (title === "Connect to Claude") {
        await expect(dialog.getByText("Checking your Claude apps…"))
          .toHaveCount(0, { timeout: 20_000 })
          .catch(() => {});
        await r.page.waitForTimeout(9_500);
      } else await r.page.waitForTimeout(1_800);
      await record(`=== ${title}`, `first-run-${branch.name}-${i + 1}`);

      if (title === "Connect to Claude" && branch.connect) {
        const connect = dialog.getByRole("button", { name: /^(Connect|Reconnect) to Claude$/ });
        if (await connect.isVisible()) {
          const see = dialog.getByRole("button", { name: "See what changes" });
          if (await see.isVisible()) {
            await see.click();
            await r.page.waitForTimeout(1_500);
            await record("--- See what changes, open", `first-run-${branch.name}-${i + 1}-see`);
            await see.click();
          }
          const started = Date.now();
          await connect.click();
          if (branch.midRun) {
            await r.page.waitForTimeout(2_500);
            await record("--- while the run goes", `first-run-${branch.name}-${i + 1}-running`);
          }
          const ended = await settled(dialog, branch.runLimit ?? 90_000);
          if (!ended) stuck.push("Connect to Claude");
          await r.page.waitForTimeout(2_500);
          await record(
            `--- after Connect to Claude (${ended ? "ended" : "STILL WAITING"} after ${Math.round((Date.now() - started) / 1000)} s)`,
            `first-run-${branch.name}-${i + 1}-connected`,
          );
        } else log.push("--- no Connect to Claude button on this step");
        if (branch.codex) {
          const codex = dialog.getByRole("button", { name: /^(Connect|Reconnect) Codex$/ });
          if (await codex.isVisible()) {
            await codex.click();
            const ended = await settled(dialog, 90_000);
            if (!ended) stuck.push("Connect Codex");
            await r.page.waitForTimeout(2_500);
            await record(
              `--- after Connect Codex (${ended ? "ended" : "STILL WAITING"})`,
              `first-run-${branch.name}-${i + 1}-codex`,
            );
          } else log.push("--- no Connect Codex button on this step");
        }
      }

      const forward = dialog.getByRole("button", { name: /^(Next|Skip|Not now|Done)$/ });
      await forward.first().click();
      await r.page.waitForTimeout(400);
    }
    const dialogLeft = await dialog.isVisible();
    log.push(`=== after setup: dialog visible ${dialogLeft}`);
    await r.page.waitForTimeout(2_500);
    await r.shot(`first-run-${branch.name}-after`);
    const focus = await r.page.evaluate(() => {
      const el = document.activeElement;
      return el && el !== document.body ? (el.textContent ?? "").trim().slice(0, 40) : "body";
    });
    log.push(`focus after setup: ${focus}`);
    // The whole window after setup, the top bar and chip included, is checked for raw text.
    const after = await r.page.locator("body").ariaSnapshot();
    rawIn("after setup", after);
    log.push(`window after setup:\n${after}`.slice(0, 2_000));
    const fakeLog = join(r.box.root, "fake-claude.log");
    const readRuns = () => (existsSync(fakeLog) ? readFileSync(fakeLog, "utf8") : "");
    const chip = r.page.locator("[data-activity] button[aria-expanded]");
    const chipText = (await chip.count()) > 0 ? ((await chip.textContent()) ?? "").trim() : null;
    log.push(`chip after setup: ${chipText ?? "(none)"}`);
    let chipTap: string | null = null;
    if (chipText !== null) {
      // Its Activity rows are checked for raw text too.
      await chip.click();
      const activity = r.page.getByRole("dialog", { name: "Activity" });
      await expect(activity).toBeVisible();
      const rows = await activity.ariaSnapshot();
      rawIn("Activity", rows);
      log.push(`Activity:\n${rows}`);
      await r.shot(`first-run-${branch.name}-activity`);
      const open = activity.getByRole("button", { name: "Open Settings" });
      if (await open.isVisible()) {
        // Kepler can't find Claude Code: its action opens Settings → Claude and runs nothing.
        const before = readRuns();
        await open.click();
        await r.page.waitForTimeout(2_500);
        const locate = r.page.getByRole("button", { name: "Locate claude.exe…" });
        const going = r.page.getByText(/^Connecting to Claude…$/);
        chipTap = `Locate shown ${await locate.first().isVisible()}, a run going ${(await going.count()) > 0}, claude runs added ${readRuns() !== before}`;
        log.push(`Open Settings: ${chipTap}`);
        await r.shot(`first-run-${branch.name}-open-settings`);
      } else await r.page.keyboard.press("Escape");
    }
    const config = join(r.box.dataDir, "config.json");
    log.push(`config.json: ${existsSync(config) ? readFileSync(config, "utf8").trim() : "(none)"}`);
    const calls = join(r.box.root, "fake-claude.log");
    const runs = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
    log.push(`claude runs: ${runs.length}`);
    const mcp = runs.filter((line) => line.startsWith('["mcp"'));
    if (mcp.length > 0) log.push(`claude mcp runs:\n${mcp.join("\n")}`);
    const claudeJson = join(claudeHome(r.box), ".claude.json");
    if (existsSync(claudeJson))
      log.push(`Claude Code's .claude.json after: ${readFileSync(claudeJson, "utf8").trim()}`);
    log.push(`raw text in the window:\n${raw.join("\n") || "(none)"}`);
    log.push(`errors:\n${r.errors.join("\n") || "(none)"}`);
    const outside = r.output.filter((line) => line.startsWith("[audit]"));
    if (outside.length > 0) log.push(`outside the app:\n${outside.join("\n")}`);
    writeFileSync(join(SHOTS, `first-run-${branch.name}.txt`), `${log.join("\n\n")}\n`);
    // The log is written first, so a failing branch still leaves it.
    expect(stuck, "a run that never ended").toEqual([]);
    expect(dialogLeft, "first run still open after setup").toBe(false);
    expect(raw).toEqual([]);
    expect(r.errors).toEqual([]);
    if (branch.chip !== undefined) expect(chipText).toBe(branch.chip);
    if (chipTap !== null)
      expect(chipTap).toBe("Locate shown true, a run going false, claude runs added false");
  });
}
