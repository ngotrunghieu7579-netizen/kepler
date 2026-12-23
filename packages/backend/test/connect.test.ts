import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGitBash } from "../src/claude-paths.js";
import {
  applyChange,
  applyChanges,
  type Change,
  type McpChange,
  type PluginChange,
} from "../src/connect/apply.js";
import { planClaudeCode, planClaudeCodeDisconnect } from "../src/connect/claude-code.js";
import { planDesktop } from "../src/connect/claude-desktop.js";
import {
  pluginHookCommands as allHookCommands,
  type PluginContent,
  readInstalledPlugin,
} from "../src/connect/claude-plugin.js";
import { type ConnectDeps, runConnectCommand } from "../src/connect/command.js";
import { type DeployInput, type FrozenCopy, pruneOldCopies } from "../src/connect/deploy.js";
import { renderDiff } from "../src/connect/diff.js";
import { confirm } from "../src/connect/prompt.js";
import { claudeCodeState, claudeDesktopState } from "../src/connect/status.js";
import { openStore } from "../src/db/open.js";
import { devCheckoutDataDir } from "../src/db/paths.js";
import { KeplerError } from "../src/errors.js";
import { connectTargetFor } from "../src/host/node-exe.js";
import { applyConnection, planConnection } from "../src/ops-app-only/connect.js";
import { runKepler } from "./cli.js";
import { freshDataDir, freshStore } from "./helpers.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-recorder.mjs", import.meta.url));
const NOW = new Date(2026, 11, 3, 10, 15, 0);

const ORIGINAL_SETTINGS = {
  model: "opus",
  permissions: { allow: ["Bash(git status)"] },
  hooks: {
    SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo pre" }] }],
  },
};

let root: string;
const savedEnv = { ...process.env };

/** A temporary Claude home, data folder, app folder and Desktop config; the fake claude. */
function rig() {
  const claudeHome = join(root, ".claude");
  const dataDir = join(root, "Kepler");
  const appRoot = join(dataDir, "app");
  const settings = join(claudeHome, "settings.json");
  const desktop = join(root, "desktop", "claude_desktop_config.json");
  // Inside the redirected claude home, where `claude` with CLAUDE_CONFIG_DIR keeps it.
  const claudeJson = join(claudeHome, ".claude.json");
  const log = join(root, "claude-calls.log");
  mkdirSync(claudeHome, { recursive: true });
  mkdirSync(join(root, "desktop"), { recursive: true });
  writeFileSync(settings, `${JSON.stringify(ORIGINAL_SETTINGS, null, 2)}\n`);
  writeFileSync(
    desktop,
    JSON.stringify(
      { globalShortcut: "Ctrl+Space", mcpServers: { other: { command: "x" } } },
      null,
      2,
    ),
  );
  process.env.KEPLER_CLAUDE_HOME = claudeHome;
  process.env.FAKE_CLAUDE_LOG = log;
  // Claude Code's hooks need Git Bash; a stand-in keeps the answer independent of this PC.
  const gitBash = join(root, "Git", "bin", "bash.exe");
  mkdirSync(join(root, "Git", "bin"), { recursive: true });
  writeFileSync(gitBash, "");

  const env = {
    KEPLER_CLAUDE_HOME: claudeHome,
    KEPLER_CLAUDE_BIN: FAKE_CLAUDE,
    FAKE_CLAUDE_LOG: log,
    CLAUDE_CODE_GIT_BASH_PATH: gitBash,
  };
  let deployCalls = 0;
  const deploy = (input: DeployInput): FrozenCopy => {
    deployCalls++;
    const dir = input.dir as string;
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist", "kepler.js"), "");
    return { dir, keplerJs: join(dir, "dist", "kepler.js") };
  };
  const output: string[] = [];
  const errors: string[] = [];
  const run = (mode: "connect" | "disconnect", argv: string[], deps: ConnectDeps = {}) =>
    runConnectCommand(mode, [...argv, "--data-dir", dataDir, "--app-root", appRoot], {
      env,
      out: (t) => void output.push(t),
      err: (t) => void errors.push(t),
      interactive: false,
      nodeExe: "C:\\Program Files\\nodejs\\node.exe",
      home: root,
      // Windows' hook quoting and Git Bash warning, whatever OS runs the test.
      platform: "win32",
      now: () => NOW,
      repoRoot: root,
      deploy,
      ...deps,
    });
  const claudeCalls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as string[])
      : [];
  return {
    claudeHome,
    dataDir,
    appRoot,
    settings,
    desktop,
    claudeJson,
    env,
    run,
    output,
    errors,
    claudeCalls,
    deployCalls: () => deployCalls,
    json: (path: string) => JSON.parse(readFileSync(path, "utf8")),
    backups: (path: string) =>
      readdirSync(join(path, "..")).filter((f) => f.includes(".kepler-backup-")),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kepler-connect-"));
});
afterEach(() => {
  process.env = { ...savedEnv };
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A .node this process loaded stays mapped (and locked) until it exits: leave it in the temp folder.
  }
});

/** What Kepler wrote into Claude Code before it was a plugin: two hooks in settings.json and a user-scope MCP entry. */
function writeLegacy(r: { settings: string; claudeJson: string }, keplerJs: string) {
  const hook = (sub: string) => ({
    type: "command",
    command: `"n" "${keplerJs}" hook ${sub} --data-dir "d"`,
  });
  const settings = structuredClone(ORIGINAL_SETTINGS) as unknown as {
    hooks: Record<string, unknown[]>;
  };
  settings.hooks.SessionStart?.push({ matcher: "", hooks: [hook("session-start")] });
  settings.hooks.SessionEnd = [{ matcher: "", hooks: [{ ...hook("session-end"), timeout: 10 }] }];
  writeFileSync(r.settings, `${JSON.stringify(settings, null, 2)}\n`);
  writeFileSync(
    r.claudeJson,
    JSON.stringify({
      numStartups: 3,
      mcpServers: {
        kepler: { type: "stdio", command: "n", args: [keplerJs, "mcp"], env: {} },
        keep: { command: "k" },
      },
    }),
  );
}

/** Kepler's plugin as the (fake) Claude Code has it installed. */
function installed(claudeHome: string) {
  return readInstalledPlugin(claudeHome);
}

/** The commands of Kepler's hooks in a plugin's content. */
function pluginHookCommands(content: PluginContent | null | undefined): string[] {
  if (!content) return [];
  return allHookCommands(content);
}

describe("renderDiff", () => {
  it("is empty for equal texts and marks only changed lines, with a little context", () => {
    expect(renderDiff("a\nb", "a\nb")).toBe("");
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].join("\n");
    const after = ["1", "2", "3", "4", "X", "6", "7", "8", "9"].join("\n");
    expect(renderDiff(before, after, 1)).toBe(["  4", "- 5", "+ X", "  6"].join("\n"));
  });

  it("shows additions", () => {
    expect(renderDiff("{\n}", '{\n  "a": 1\n}')).toBe('  {\n+   "a": 1\n  }');
  });
});

describe("confirm", () => {
  it("--yes skips the question; no terminal without --yes means no", async () => {
    const asked: string[] = [];
    const ask = async (q: string) => {
      asked.push(q);
      return "y";
    };
    expect(await confirm("ok?", { yes: true, interactive: false, ask })).toBe(true);
    expect(await confirm("ok?", { interactive: false, ask })).toBe(false);
    expect(asked).toEqual([]);
    expect(await confirm("ok?", { interactive: true, ask })).toBe(true);
    expect(await confirm("ok?", { interactive: true, ask: async () => "" })).toBe(false);
    expect(await confirm("ok?", { interactive: true, ask: async () => "n" })).toBe(false);
  });
});

describe("planClaudeCode", () => {
  const keplerJs = "C:\\Kepler\\app\\20261203-101500-abc1234\\dist\\kepler.js";
  const input = () => ({
    claudeHome: join(root, ".claude"),
    claudeJsonPath: join(root, ".claude", ".claude.json"),
    nodeExe: "C:\\node\\node.exe",
    keplerJs,
    dataDir: "C:\\Users\\me\\Kepler",
    platform: "win32" as const,
  });

  it("plans only the plugin, with Kepler's server and its hooks, and leaves settings.json alone", () => {
    rig();
    const changes = planClaudeCode(input());
    expect(changes.map((c) => c.kind)).toEqual(["plugin"]);
    const plugin = changes[0] as PluginChange;
    expect(plugin.path).toBe(join("C:\\Users\\me\\Kepler", "claude-plugin"));
    expect(plugin.before).toBeNull();
    expect(plugin.configDir).toBeUndefined();
    expect(plugin.after).toEqual({
      mcpServers: {
        kepler: {
          type: "stdio",
          command: "C:\\node\\node.exe",
          args: [keplerJs, "mcp"],
          env: { KEPLER_DATA_DIR: "C:\\Users\\me\\Kepler", KEPLER_CLIENT: "claude-code" },
        },
      },
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: "command",
                command: `"C:\\node\\node.exe" "${keplerJs}" hook session-start --data-dir "C:\\Users\\me\\Kepler"`,
              },
            ],
          },
        ],
        SessionEnd: [
          {
            hooks: [
              {
                type: "command",
                command: `"C:\\node\\node.exe" "${keplerJs}" hook session-end --data-dir "C:\\Users\\me\\Kepler"`,
                timeout: 10,
              },
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: `"C:\\node\\node.exe" "${keplerJs}" hook stop --data-dir "C:\\Users\\me\\Kepler"`,
                timeout: 10,
              },
            ],
          },
        ],
        PostToolUse: ["Bash", "PowerShell"].map((tool) => ({
          matcher: tool,
          hooks: [
            {
              type: "command",
              command: `"C:\\node\\node.exe" "${keplerJs}" hook progress --data-dir "C:\\Users\\me\\Kepler"`,
              timeout: 10,
              if: `${tool}(git commit *)`,
            },
          ],
        })),
      },
    });
  });

  it("takes out the hooks and MCP entry from before the plugin, and only those", () => {
    const r = rig();
    writeLegacy(r, "C:\\old\\kepler.js");
    const changes = planClaudeCode(input());
    expect(changes.map((c) => c.kind)).toEqual(["file", "mcp", "plugin"]);
    const file = changes[0] as Extract<Change, { kind: "file" }>;
    expect(JSON.parse(file.after)).toEqual(ORIGINAL_SETTINGS);
    const mcp = changes[1] as McpChange;
    expect(mcp.before?.args).toEqual(["C:\\old\\kepler.js", "mcp"]);
    expect(mcp.after).toBeNull();
  });

  it("a settings.json that is not valid JSON doesn't block the plugin: it is left alone (CF-9)", () => {
    const r = rig();
    writeFileSync(r.settings, "{ not json");
    expect(planClaudeCode(input()).map((c) => c.kind)).toEqual(["plugin"]);
    expect(readFileSync(r.settings, "utf8")).toBe("{ not json");
  });

  it("does not create settings.json just to say there is nothing to remove", () => {
    const r = rig();
    rmSync(r.settings);
    expect(planClaudeCode(input()).map((c) => c.kind)).toEqual(["plugin"]);
  });

  it("points `claude` at a redirected claude home, and only then", () => {
    rig();
    const plugin = planClaudeCode({ ...input(), sandboxed: true })[0] as PluginChange;
    expect(plugin.configDir).toBe(join(root, ".claude"));
  });
});

describe("planDesktop", () => {
  it("sets mcpServers.kepler with KEPLER_CLIENT claude-desktop and keeps the rest", () => {
    const r = rig();
    const [change] = planDesktop({
      configPath: r.desktop,
      nodeExe: "C:\\node\\node.exe",
      keplerJs: "C:\\Kepler\\app\\x\\dist\\kepler.js",
      dataDir: "C:\\Users\\me\\Kepler",
    });
    if (change?.kind !== "file") throw new Error("no file change");
    const after = JSON.parse(change.after);
    expect(after.globalShortcut).toBe("Ctrl+Space");
    expect(after.mcpServers.other).toEqual({ command: "x" });
    expect(after.mcpServers.kepler).toEqual({
      command: "C:\\node\\node.exe",
      args: ["C:\\Kepler\\app\\x\\dist\\kepler.js", "mcp"],
      env: { KEPLER_DATA_DIR: "C:\\Users\\me\\Kepler", KEPLER_CLIENT: "claude-desktop" },
    });
    const diff = renderDiff(change.before as string, change.after.trimEnd());
    expect(diff).not.toContain("Ctrl+Space\n-");
    expect(diff.split("\n").some((l) => l.startsWith("-"))).toBe(false);
  });
});

describe("kepler connect claude-code", () => {
  it("shows the diff, writes the plugin and installs it through claude, and leaves settings.json alone", async () => {
    const r = rig();
    const settingsBefore = readFileSync(r.settings, "utf8");
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);

    const dir = join(r.appRoot, "20261203-101500-nogit");
    const marketplace = join(r.dataDir, "claude-plugin");
    expect(r.claudeCalls()).toEqual([
      ["plugin", "marketplace", "add", marketplace, "--scope", "user"],
      ["plugin", "install", "kepler@kepler", "--scope", "user"],
    ]);
    const plugin = installed(r.claudeHome);
    expect(plugin?.enabled).toBe(true);
    expect(plugin?.content?.mcpServers.kepler.args).toEqual([
      join(dir, "dist", "kepler.js"),
      "mcp",
    ]);
    expect(plugin?.content?.mcpServers.kepler.env).toEqual({
      KEPLER_DATA_DIR: r.dataDir,
      KEPLER_CLIENT: "claude-code",
      KEPLER_HANDOFF_KEY: expect.stringMatching(/^kh1_[a-f0-9]{64}$/),
    });
    const commands = pluginHookCommands(plugin?.content);
    expect(commands.map((c) => /hook ([a-z-]+)/.exec(c)?.[1])).toEqual([
      "session-start",
      "session-end",
      "stop",
      "progress",
      "progress",
    ]);
    expect(commands[0]).toContain('kepler.js" hook session-start');
    expect(plugin?.content?.hooks.SessionEnd?.[0]?.hooks[0]?.timeout).toBe(10);

    // Kepler's own copy of the plugin is a marketplace Claude Code can read.
    expect(r.json(join(marketplace, ".claude-plugin", "marketplace.json")).plugins[0].source).toBe(
      "./plugins/kepler",
    );
    expect(
      r.json(join(marketplace, "plugins", "kepler", ".claude-plugin", "plugin.json")).version,
    ).toMatch(/^1\.0\.\d+$/);

    // The user's own settings are not touched: only `claude plugin` writes them.
    const settings = r.json(r.settings);
    expect(settings.hooks).toEqual(ORIGINAL_SETTINGS.hooks);
    expect(settings.enabledPlugins).toEqual({ "kepler@kepler": true });
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(settingsBefore).not.toContain("kepler");

    // The preview showed the plugin before anything was written.
    const shown = r.output.join("");
    expect(shown).toContain("Claude Code plugin (kepler@kepler)");
    expect(shown).not.toContain("kh1_");
    expect(shown).toContain("hook session-start");

    // It ends by naming the real import command, run from the new copy (never the checkout).
    expect(shown).toContain(`node "${join(dir, "dist", "kepler.js")}" import`);

    // The first connect starts automatic summarizing.
    const store = openStore({ dataDir: r.dataDir });
    const since = store.db
      .prepare("select value from meta where key = 'auto_summarize_since'")
      .get();
    store.close();
    expect(since).toBeDefined();
  });

  it("changes nothing the second time", async () => {
    const r = rig();
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
    const settingsAfterFirst = readFileSync(r.settings, "utf8");
    const callsAfterFirst = r.claudeCalls().length;
    const deploysAfterFirst = r.deployCalls();

    r.output.length = 0;
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
    expect(r.output.join("")).toContain("Nothing to change");
    expect(readFileSync(r.settings, "utf8")).toBe(settingsAfterFirst);
    expect(r.claudeCalls()).toHaveLength(callsAfterFirst);
    expect(r.deployCalls()).toBe(deploysAfterFirst);
  });

  it("answering n writes nothing and makes no copy", async () => {
    const r = rig();
    const before = readFileSync(r.settings, "utf8");
    const code = await r.run("connect", ["claude-code"], {
      interactive: true,
      ask: async () => "n",
    });
    expect(code).toBe(1);
    expect(readFileSync(r.settings, "utf8")).toBe(before);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.claudeCalls()).toHaveLength(0);
    expect(r.deployCalls()).toBe(0);
    expect(existsSync(r.appRoot)).toBe(false);
    expect(existsSync(join(r.dataDir, "claude-plugin"))).toBe(false);
    expect(r.output.join("")).toContain("Nothing was changed");
  });

  it("without a terminal and without --yes it asks nothing and writes nothing", async () => {
    const r = rig();
    const before = readFileSync(r.settings, "utf8");
    expect(await r.run("connect", ["claude-code"])).toBe(1);
    expect(readFileSync(r.settings, "utf8")).toBe(before);
    expect(r.deployCalls()).toBe(0);
  });

  it("answering y applies", async () => {
    const r = rig();
    expect(
      await r.run("connect", ["claude-code"], { interactive: true, ask: async () => "y" }),
    ).toBe(0);
    expect(installed(r.claudeHome)?.enabled).toBe(true);
  });

  it("moves a connection from before the plugin into the plugin: old hooks and MCP entry out, the rest kept", async () => {
    const r = rig();
    writeLegacy(r, "C:\\old\\kepler.js");
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
    expect(r.claudeCalls().map((c) => c.slice(0, 3).join(" "))).toEqual([
      "mcp remove --scope",
      "plugin marketplace add",
      "plugin install kepler@kepler",
    ]);
    const settings = r.json(r.settings);
    expect(settings.hooks).toEqual(ORIGINAL_SETTINGS.hooks);
    expect(settings.model).toBe("opus");
    const claudeJson = r.json(r.claudeJson);
    expect(claudeJson.mcpServers).toEqual({ keep: { command: "k" } });
    expect(claudeJson.numStartups).toBe(3);
    expect(r.backups(r.settings)).toHaveLength(1);
    expect(installed(r.claudeHome)?.enabled).toBe(true);
  });

  it("a moved copy updates the installed plugin to a higher version", async () => {
    const r = rig();
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
    const first = installed(r.claudeHome);
    // A newer frozen copy: the next connect makes another one, a second later.
    expect(
      await r.run("connect", ["claude-code", "--yes"], {
        now: () => new Date(NOW.getTime() + 1000),
      }),
    ).toBe(0);
    const second = installed(r.claudeHome);
    expect(r.claudeCalls().at(-1)?.slice(0, 3)).toEqual(["plugin", "update", "kepler@kepler"]);
    expect(second?.version).not.toBe(first?.version);
    expect(second?.content?.mcpServers.kepler.args[0]).toContain("20261203-101501");
  });

  it("writes the plugin's files and prints the claude commands when claude cannot be found", async () => {
    const r = rig();
    const { KEPLER_CLAUDE_BIN: _unused, ...envWithoutClaude } = r.env;
    expect(
      await r.run("connect", ["claude-code", "--yes"], { env: envWithoutClaude, where: () => [] }),
    ).toBe(0);
    expect(r.claudeCalls()).toHaveLength(0);
    expect(existsSync(join(r.dataDir, "claude-plugin", "plugins", "kepler", ".mcp.json"))).toBe(
      true,
    );
    const shown = r.output.join("");
    expect(shown).toContain(
      `claude plugin marketplace add "${join(r.dataDir, "claude-plugin")}" --scope user`,
    );
    expect(shown).toContain("claude plugin install kepler@kepler --scope user");
  });

  it("refuses a relative --data-dir and a missing dist", async () => {
    const r = rig();
    const relative = await runConnectCommand(
      "connect",
      ["claude-code", "--yes", "--data-dir", "rel"],
      {
        env: r.env,
        out: () => {},
        err: (t) => void r.errors.push(t),
        interactive: false,
      },
    );
    expect(relative).toBe(1);
    expect(r.errors.join("")).toContain("absolute");

    const r2 = await runConnectCommand(
      "connect",
      ["claude-code", "--yes", "--data-dir", r.dataDir],
      {
        env: r.env,
        out: () => {},
        err: (t) => void r.errors.push(t),
        repoRoot: root, // no packages/backend/dist/kepler.js here
        interactive: false,
      },
    );
    expect(r2).toBe(1);
    expect(r.errors.join("")).toContain("pnpm build");
  });

  it("prunes old copies after connecting but keeps the newest two and any a config still points at", async () => {
    const r = rig();
    const recent = join(r.appRoot, "20261130-080000-ccccccc");
    const used = join(r.appRoot, "20261102-080000-bbbbbbb");
    const old = join(r.appRoot, "20261101-080000-aaaaaaa");
    for (const d of [old, used, recent]) mkdirSync(join(d, "dist"), { recursive: true });
    writeFileSync(
      r.desktop,
      JSON.stringify({
        // Upper case: Windows paths are compared without regard to case.
        mcpServers: {
          kepler: { command: "node", args: [join(used, "dist", "kepler.js").toUpperCase()] },
        },
      }),
    );
    expect(
      await r.run("connect", ["claude-code", "--yes"], {
        env: { ...r.env, KEPLER_DESKTOP_CONFIG: r.desktop },
      }),
    ).toBe(0);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(`${old}.deleting`)).toBe(false);
    expect(existsSync(used)).toBe(true);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(join(r.appRoot, "20261203-101500-nogit"))).toBe(true);
  });
});

describe("kepler disconnect claude-code", () => {
  it("uninstalls the plugin, drops its marketplace and folder, and leaves settings.json as it was", async () => {
    const r = rig();
    await r.run("connect", ["claude-code", "--yes"]);
    expect(await r.run("disconnect", ["claude-code", "--yes"])).toBe(0);
    expect(r.claudeCalls().slice(-2)).toEqual([
      ["plugin", "uninstall", "kepler@kepler", "--scope", "user"],
      ["plugin", "marketplace", "remove", "kepler"],
    ]);
    expect(installed(r.claudeHome)).toBeNull();
    expect(existsSync(join(r.dataDir, "claude-plugin"))).toBe(false);
    const settings = r.json(r.settings);
    expect(settings.hooks).toEqual(ORIGINAL_SETTINGS.hooks);
    expect(settings.enabledPlugins).toEqual({});
  });

  it("also takes out hooks and an MCP entry from before the plugin", async () => {
    const r = rig();
    writeLegacy(r, "C:\\old\\kepler.js");
    expect(await r.run("disconnect", ["claude-code", "--yes"])).toBe(0);
    expect(r.json(r.settings)).toEqual(ORIGINAL_SETTINGS);
    expect(r.json(r.claudeJson).mcpServers).toEqual({ keep: { command: "k" } });
    expect(r.backups(r.settings)).toHaveLength(1);
  });

  it("keeps a hook group that holds somebody else's hook next to Kepler's", () => {
    const r = rig();
    const settings = {
      hooks: {
        SessionEnd: [
          {
            matcher: "",
            hooks: [
              { type: "command", command: '"n" "C:\\x\\kepler.js" hook session-end', timeout: 10 },
              { type: "command", command: "echo mine" },
            ],
          },
        ],
      },
    };
    writeFileSync(r.settings, JSON.stringify(settings));
    const file = planClaudeCodeDisconnect({ claudeHome: r.claudeHome, dataDir: r.dataDir }).find(
      (c) => c.kind === "file",
    );
    if (file?.kind !== "file") throw new Error("no change");
    expect(JSON.parse(file.after)).toEqual({
      hooks: { SessionEnd: [{ matcher: "", hooks: [{ type: "command", command: "echo mine" }] }] },
    });
  });

  it("says so when there is nothing to remove", async () => {
    const r = rig();
    expect(await r.run("disconnect", ["claude-code", "--yes"])).toBe(0);
    expect(r.output.join("")).toContain("Nothing to change");
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.claudeCalls()).toHaveLength(0);
  });
});

describe("kepler connect claude-desktop", () => {
  it("writes the entry, says to restart Desktop, and disconnect restores the file", async () => {
    const r = rig();
    const original = r.json(r.desktop);
    expect(await r.run("connect", ["claude-desktop", "--yes", "--config", r.desktop])).toBe(0);
    expect(r.json(r.desktop).mcpServers.kepler.env.KEPLER_CLIENT).toBe("claude-desktop");
    expect(r.json(r.desktop).mcpServers.other).toEqual({ command: "x" });
    expect(r.output.join("")).toContain("Restart Claude Desktop");
    expect(r.backups(r.desktop)).toHaveLength(1);
    expect(r.claudeCalls()).toHaveLength(0);

    const again = readFileSync(r.desktop, "utf8");
    expect(await r.run("connect", ["claude-desktop", "--yes", "--config", r.desktop])).toBe(0);
    expect(readFileSync(r.desktop, "utf8")).toBe(again);

    expect(await r.run("disconnect", ["claude-desktop", "--yes", "--config", r.desktop])).toBe(0);
    expect(r.json(r.desktop)).toEqual(original);
  });

  it("with several live configs lists them and asks for --config", async () => {
    const r = rig();
    const local = join(root, "local");
    const a = join(local, "Claude-Data", "claude_aaa");
    const b = join(local, "Claude-Data", "claude_bbb");
    for (const d of [a, b]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "claude_desktop_config.json"), "{}");
    }
    const env = { ...r.env, LOCALAPPDATA: local, APPDATA: join(root, "nothing") };
    expect(await r.run("connect", ["claude-desktop", "--yes"], { env })).toBe(1);
    const said = r.errors.join("");
    expect(said).toContain("--config");
    expect(said).toContain(join(a, "claude_desktop_config.json"));
    expect(said).toContain(join(b, "claude_desktop_config.json"));
    expect(readFileSync(join(a, "claude_desktop_config.json"), "utf8")).toBe("{}");
  });

  it("uses the one live config it finds", async () => {
    const r = rig();
    const local = join(root, "local");
    const d = join(local, "Claude-Data", "claude_only");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "claude_desktop_config.json"), "{}");
    const env = { ...r.env, LOCALAPPDATA: local, APPDATA: join(root, "nothing") };
    expect(await r.run("connect", ["claude-desktop", "--yes"], { env })).toBe(0);
    expect(
      JSON.parse(readFileSync(join(d, "claude_desktop_config.json"), "utf8")).mcpServers.kepler,
    ).toBeDefined();
  });
});

describe("applyChange", () => {
  it("fails with the manual command when claude is missing", async () => {
    const change: McpChange = {
      kind: "mcp",
      path: join(root, ".claude.json"),
      label: "x",
      before: null,
      after: { command: "n", args: ["l", "mcp"], env: {} },
    };
    await expect(applyChange(change, { claude: null, now: NOW })).rejects.toThrow(
      /claude mcp add-json --scope user kepler/,
    );
  });

  /** The file change that takes Kepler's old hooks out of settings.json. */
  const plan = (r: ReturnType<typeof rig>) => {
    writeLegacy(r, "C:\\x\\kepler.js");
    const file = planClaudeCode({
      claudeHome: r.claudeHome,
      nodeExe: "n",
      keplerJs: "C:\\x\\kepler.js",
      dataDir: "d",
    }).find((c) => c.kind === "file");
    if (file?.kind !== "file") throw new Error("no file change");
    return file;
  };

  it("refuses to overwrite a file that changed after it was planned, and writes nothing", async () => {
    const r = rig();
    const change = plan(r);
    const theirs = `${JSON.stringify({ ...ORIGINAL_SETTINGS, model: "sonnet" }, null, 2)}\n`;
    writeFileSync(r.settings, theirs);
    await expect(applyChange(change, { claude: null, now: NOW })).rejects.toThrow(
      /changed while connect was waiting; run it again/,
    );
    expect(readFileSync(r.settings, "utf8")).toBe(theirs);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(readdirSync(r.claudeHome).some((f) => f.includes("kepler-tmp"))).toBe(false);
  });

  it("refuses when a file it planned to change has gone", async () => {
    const r = rig();
    const change = plan(r);
    rmSync(r.settings);
    await expect(applyChange(change, { claude: null, now: NOW })).rejects.toThrow(
      /changed while connect/,
    );
    expect(existsSync(r.settings)).toBe(false);
  });

  it("does not care when only the formatting changed", async () => {
    const r = rig();
    const change = plan(r);
    writeFileSync(r.settings, JSON.stringify(JSON.parse(readFileSync(r.settings, "utf8"))));
    await applyChange(change, { claude: null, now: NOW });
    expect(r.json(r.settings)).toEqual(ORIGINAL_SETTINGS);
  });

  it("never overwrites a backup made in the same second", async () => {
    const r = rig();
    await applyChange(plan(r), { claude: null, now: NOW });
    expect(r.backups(r.settings)).toHaveLength(1);
    await applyChange(plan(r), { claude: null, now: NOW });
    const both = r.backups(r.settings).sort();
    expect(both).toHaveLength(2);
    for (const backup of both) {
      expect(
        JSON.parse(readFileSync(join(r.claudeHome, backup), "utf8")).hooks.SessionEnd,
      ).toBeDefined();
    }
  });
});

describe("connect from the app: plan, then apply", () => {
  const KEPLER_JS = "C:\\Kepler\\app\\20261203-101500-abc1234\\dist\\kepler.js";

  /** The rig plus the options a host would pass: its own kepler.js, a node, the data folder, and Claude's temporary folders. */
  function appRig() {
    const r = rig();
    const env = { ...r.env, KEPLER_DESKTOP_CONFIG: r.desktop };
    const plan = (client: "claude-code" | "claude-desktop", action: "connect" | "disconnect") =>
      planConnection({
        client,
        action,
        keplerJs: KEPLER_JS,
        nodeExe: "C:\\node\\node.exe",
        dataDir: r.dataDir,
        env,
      });
    return { ...r, env, plan };
  }
  const code = async (fn: () => unknown) => {
    try {
      await fn();
    } catch (error) {
      if (error instanceof KeplerError) return error.code;
      throw error;
    }
    return null;
  };

  it("plan shows a diff and writes nothing", async () => {
    const r = appRig();
    const settingsBefore = readFileSync(r.settings, "utf8");
    const desktopBefore = readFileSync(r.desktop, "utf8");

    const code_ = await r.plan("claude-code", "connect");
    const desktop = await r.plan("claude-desktop", "connect");

    expect(code_.token).toMatch(/^[0-9a-f]{64}$/);
    expect(code_.changes.map((c) => c.path)).toEqual([join(r.dataDir, "claude-plugin")]);
    const plugin = code_.changes[0];
    expect(plugin?.label).toBe("Claude Code plugin (kepler@kepler)");
    // The app plans with this machine's quoting: "…" on Windows, '…' elsewhere.
    expect(plugin?.diff).toContain(
      process.platform === "win32"
        ? 'kepler.js\\" hook session-start'
        : "kepler.js' hook session-start",
    );
    expect(plugin?.diff).toContain("KEPLER_CLIENT");
    expect(plugin?.diff.split("\n").some((l) => l.startsWith("-"))).toBe(false);
    expect(desktop.changes.map((c) => c.path)).toEqual([r.desktop]);
    expect(desktop.changes[0]?.diff).toContain('"kepler"');

    // Nothing was touched: no config, no backup, no claude call, no plugin files.
    expect(readFileSync(r.settings, "utf8")).toBe(settingsBefore);
    expect(readFileSync(r.desktop, "utf8")).toBe(desktopBefore);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.backups(r.desktop)).toHaveLength(0);
    expect(r.claudeCalls()).toHaveLength(0);
    expect(existsSync(r.claudeJson)).toBe(false);
    expect(existsSync(join(r.dataDir, "claude-plugin"))).toBe(false);
  });

  it("the same config and plan give the same token; a changed file gives another", async () => {
    const r = appRig();
    const first = (await r.plan("claude-desktop", "connect")).token;
    expect((await r.plan("claude-desktop", "connect")).token).toBe(first);
    writeFileSync(r.desktop, `${readFileSync(r.desktop, "utf8")} `);
    expect((await r.plan("claude-desktop", "connect")).token).not.toBe(first);
  });

  it("apply installs the plugin, moves the old entries out, backs up, and reports it", async () => {
    const r = appRig();
    writeLegacy(r, "C:\\old\\kepler.js");
    const { token } = await r.plan("claude-code", "connect");
    const store = freshStore();
    const result = await applyConnection(token, { now: NOW, store });
    expect(result.written).toEqual([r.settings, r.claudeJson, join(r.dataDir, "claude-plugin")]);
    expect(result.backups).toHaveLength(1);
    expect(result.manual).toEqual([]);
    expect(r.json(r.settings).hooks).toEqual(ORIGINAL_SETTINGS.hooks);
    expect(r.json(r.claudeJson).mcpServers).toEqual({ keep: { command: "k" } });
    expect(installed(r.claudeHome)?.content?.mcpServers.kepler.args).toEqual([KEPLER_JS, "mcp"]);
    // Like `kepler connect`, the first Claude Code connection starts automatic summarizing.
    expect(
      store.db.prepare("select value from meta where key = 'auto_summarize_since'").get(),
    ).toBeDefined();
    store.close();

    // A plan is used once.
    expect(await code(() => applyConnection(token))).toBe("not_found");
  });

  it("apply with a stale token refuses and writes nothing", async () => {
    const r = appRig();
    writeLegacy(r, "C:\\old\\kepler.js");
    const { token } = await r.plan("claude-code", "connect");
    const theirs = `${JSON.stringify({ ...ORIGINAL_SETTINGS, model: "sonnet" }, null, 2)}\n`;
    writeFileSync(r.settings, theirs);

    expect(await code(() => applyConnection(token))).toBe("config_changed");
    expect(readFileSync(r.settings, "utf8")).toBe(theirs);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.claudeCalls()).toHaveLength(0);
    expect(readdirSync(r.claudeHome).some((f) => f.includes("kepler-tmp"))).toBe(false);
  });

  it("apply notices the plugin was installed or changed after the plan", async () => {
    const r = appRig();
    const { token } = await r.plan("claude-code", "connect");
    // Somebody else got there first, with another copy of Kepler.
    const other = await planConnection({
      client: "claude-code",
      action: "connect",
      keplerJs: "C:\\other\\kepler.js",
      nodeExe: "n",
      dataDir: r.dataDir,
      env: r.env,
    });
    await applyConnection(other.token);
    expect(await code(() => applyConnection(token))).toBe("config_changed");
  });

  it("says so when Claude Desktop has no config yet", async () => {
    const r = appRig();
    rmSync(r.desktop);
    await expect(r.plan("claude-desktop", "connect")).rejects.toMatchObject({
      details: { code: "desktop_not_found" },
    });
  });

  it("changes to the rest of .claude.json do not make a plan stale, but a new kepler entry does", async () => {
    const r = appRig();
    writeFileSync(r.claudeJson, JSON.stringify({ numStartups: 1 }));
    const { token } = await r.plan("claude-code", "connect");
    writeFileSync(r.claudeJson, JSON.stringify({ numStartups: 2 })); // Claude Code does this all the time
    expect(await code(() => applyConnection(token))).toBeNull();

    writeLegacy(r, "C:\\old\\kepler.js");
    const again = await r.plan("claude-code", "connect");
    writeFileSync(
      r.claudeJson,
      JSON.stringify({ mcpServers: { kepler: { command: "somebody else's" } } }),
    );
    expect(await code(() => applyConnection(again.token))).toBe("config_changed");
  });

  it("if one file is refused, no file is written", async () => {
    const r = appRig();
    writeLegacy(r, "C:\\old\\kepler.js");
    const changes = [
      ...planClaudeCode({
        claudeHome: r.claudeHome,
        nodeExe: "n",
        keplerJs: KEPLER_JS,
        dataDir: r.dataDir,
      }),
      ...planDesktop({
        configPath: r.desktop,
        nodeExe: "n",
        keplerJs: KEPLER_JS,
        dataDir: r.dataDir,
      }),
    ];
    expect(changes.filter((c) => c.kind === "file")).toHaveLength(2);
    const settingsBefore = readFileSync(r.settings, "utf8");
    // The second file changes after the plan; the first is still as planned.
    writeFileSync(r.desktop, JSON.stringify({ somebody: "else" }));

    await expect(applyChanges(changes, { claude: null, now: NOW })).rejects.toThrow(
      /changed while connect/,
    );
    expect(readFileSync(r.settings, "utf8")).toBe(settingsBefore);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.backups(r.desktop)).toHaveLength(0);
    expect(JSON.parse(readFileSync(r.desktop, "utf8"))).toEqual({ somebody: "else" });
    expect(existsSync(join(r.dataDir, "claude-plugin"))).toBe(false);
  });

  /** A plan's file change, then a claude step that runs `meanwhile` on the file and fails. */
  const failAfter = async (
    path: string,
    before: string | null,
    after: string,
    meanwhile: string,
  ) => {
    if (before !== null) writeFileSync(path, before);
    const script = join(dirname(path), "failing-claude.cjs");
    writeFileSync(
      script,
      `const fs = require("node:fs"); const path = ${JSON.stringify(path)}; ${meanwhile}; process.exit(1);`,
    );
    const json = (text: string) => JSON.stringify(JSON.parse(text), null, 2);
    const changes: Change[] = [
      {
        kind: "file",
        path,
        label: "settings",
        before: before === null ? null : json(before),
        after,
        text: after,
      },
      {
        kind: "mcp",
        path: join(dirname(path), ".claude.json"),
        label: "entry",
        before: { command: "old", args: [], env: {} },
        after: null,
      },
    ];
    await expect(
      applyChanges(changes, {
        claude: { command: process.execPath, prefixArgs: [script], env: {} },
        now: NOW,
      }),
    ).rejects.toThrow(/failed/);
  };
  const backupsIn = (path: string) =>
    readdirSync(dirname(path)).filter((f) => f.includes(".kepler-backup-"));
  const WITH_HOOK = '{\n\t"model": "opus",\n\t"hooks": {\n\t\t"SessionStart": ["ours"]\n\t}\n}\n';
  const NO_HOOK = '{\n\t"model": "opus"\n}\n';

  it("a failed connect puts its own change back and keeps one made meanwhile", async () => {
    const path = join(freshDataDir(), "settings.json");
    await failAfter(
      path,
      WITH_HOOK,
      NO_HOOK,
      'const j = JSON.parse(fs.readFileSync(path, "utf8")); j.model = "sonnet"; j.theirs = true; fs.writeFileSync(path, JSON.stringify(j, null, "\\t"))',
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      model: "sonnet",
      hooks: { SessionStart: ["ours"] },
      theirs: true,
    });
    expect(readFileSync(path, "utf8")).toContain('\n\t"model"'); // the file's own layout
    expect(backupsIn(path)).toHaveLength(0);
  });

  it("a failed connect keeps the backup when the same setting was changed meanwhile", async () => {
    const path = join(freshDataDir(), "settings.json");
    const theirs = '{"hooks":{"SessionStart":["theirs"]}}';
    await failAfter(path, WITH_HOOK, NO_HOOK, `fs.writeFileSync(path, ${JSON.stringify(theirs)})`);
    expect(JSON.parse(readFileSync(path, "utf8")).hooks).toEqual({ SessionStart: ["theirs"] });
    const [backup] = backupsIn(path);
    expect(readFileSync(join(dirname(path), backup as string), "utf8")).toBe(WITH_HOOK);
  });

  it("a failed connect leaves a file that no longer parses as it is, with the backup beside it", async () => {
    const path = join(freshDataDir(), "settings.json");
    await failAfter(path, WITH_HOOK, NO_HOOK, 'fs.writeFileSync(path, "{ half")');
    expect(readFileSync(path, "utf8")).toBe("{ half");
    expect(backupsIn(path)).toHaveLength(1);
  });

  it("a failed connect removes a file it made, but not what was added to it", async () => {
    const path = join(freshDataDir(), "settings.json");
    const ours = '{\n  "mcpServers": {\n    "kepler": {}\n  }\n}\n';
    await failAfter(path, null, ours, "");
    expect(existsSync(path)).toBe(false);
    await failAfter(
      path,
      null,
      ours,
      "fs.writeFileSync(path, JSON.stringify({ ...JSON.parse(fs.readFileSync(path)), theirs: 1 }))",
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ theirs: 1 });
  });

  it("if the plugin can't be installed, the old hooks and MCP entry are put back", async () => {
    const r = appRig();
    writeLegacy(r, "C:\\old\\kepler.js");
    const settingsBefore = readFileSync(r.settings, "utf8");
    const { token } = await r.plan("claude-code", "connect");
    process.env.FAKE_CLAUDE_FAIL_PLUGIN = "1";
    await expect(applyConnection(token)).rejects.toMatchObject({
      details: { code: "claude_failed" },
    });
    expect(readFileSync(r.settings, "utf8")).toBe(settingsBefore);
    expect(r.backups(r.settings)).toHaveLength(0);
    expect(r.json(r.claudeJson).mcpServers.kepler.args).toEqual(["C:\\old\\kepler.js", "mcp"]);
    expect(readdirSync(r.claudeHome).some((f) => f.includes("kepler-tmp"))).toBe(false);
    expect(installed(r.claudeHome)).toBeNull();
  });

  it("without claude it writes the plugin's files and hands back the commands to run", async () => {
    const r = appRig();
    const { KEPLER_CLAUDE_BIN: _unused, ...noClaude } = r.env;
    const missing = join(root, "no-such-claude.exe");
    const env = { ...noClaude, KEPLER_CLAUDE_BIN: missing };
    const plan = await planConnection({
      client: "claude-code",
      action: "connect",
      keplerJs: KEPLER_JS,
      nodeExe: "n",
      dataDir: r.dataDir,
      env,
    });
    expect(plan.manual).toEqual([
      `claude plugin marketplace add "${join(r.dataDir, "claude-plugin")}" --scope user`,
      "claude plugin install kepler@kepler --scope user",
    ]);
    const result = await applyConnection(plan.token);
    expect(result.written).toEqual([]); // written, not installed: nothing to report as done
    expect(result.manual).toEqual(plan.manual);
    expect(existsSync(join(r.dataDir, "claude-plugin", "plugins", "kepler", ".mcp.json"))).toBe(
      true,
    );
    expect(r.claudeCalls()).toHaveLength(0);
  });

  /** Plans with a `claude` that can't be found. */
  const planWithoutClaude = (r: ReturnType<typeof appRig>, action: "connect" | "disconnect") =>
    planConnection({
      client: "claude-code",
      action,
      keplerJs: action === "connect" ? "C:\\moved\\kepler.js" : KEPLER_JS,
      nodeExe: "n",
      dataDir: r.dataDir,
      env: { ...r.env, KEPLER_CLAUDE_BIN: join(root, "no-such-claude.exe") },
    });

  it("without claude, the commands for an installed plugin update it and turn it back on", async () => {
    const r = appRig();
    await applyConnection((await r.plan("claude-code", "connect")).token);
    const settings = r.json(r.settings);
    settings.enabledPlugins["kepler@kepler"] = false;
    writeFileSync(r.settings, JSON.stringify(settings));
    expect((await planWithoutClaude(r, "connect")).manual).toEqual([
      "claude plugin update kepler@kepler --scope user",
      "claude plugin enable kepler@kepler --scope user",
    ]);
  });

  it("without claude, disconnect removes the plugin's files and hands back the commands", async () => {
    const r = appRig();
    await applyConnection((await r.plan("claude-code", "connect")).token);
    const settingsBefore = readFileSync(r.settings, "utf8");
    const calls = r.claudeCalls().length;
    const plan = await planWithoutClaude(r, "disconnect");
    expect(plan.manual).toEqual([
      "claude plugin uninstall kepler@kepler --scope user",
      "claude plugin marketplace remove kepler",
    ]);
    const result = await applyConnection(plan.token);
    expect(result.manual).toEqual(plan.manual);
    expect(existsSync(join(r.dataDir, "claude-plugin"))).toBe(false);
    expect(readFileSync(r.settings, "utf8")).toBe(settingsBefore);
    expect(r.claudeCalls()).toHaveLength(calls);
  });

  it("disconnect plans and applies like connect, and nothing to change is an empty plan", async () => {
    const r = appRig();
    expect((await r.plan("claude-desktop", "disconnect")).changes).toEqual([]);
    expect((await r.plan("claude-code", "disconnect")).changes).toEqual([]);
    await applyConnection((await r.plan("claude-desktop", "connect")).token);
    const out = await r.plan("claude-desktop", "disconnect");
    expect(out.changes).toHaveLength(1);
    await applyConnection(out.token);
    expect(r.json(r.desktop)).toEqual({
      globalShortcut: "Ctrl+Space",
      mcpServers: { other: { command: "x" } },
    });
  });

  it("a broken config is an invalid error and nothing else happens", async () => {
    const r = appRig();
    writeFileSync(r.desktop, "{ not json");
    expect(await code(() => r.plan("claude-desktop", "connect"))).toBe("invalid");
    // A broken Claude Code settings.json does not block the plugin (CF-9).
    writeFileSync(r.settings, "{ not json");
    expect((await r.plan("claude-code", "connect")).changes.map((c) => c.label)).toEqual([
      "Claude Code plugin (kepler@kepler)",
    ]);
  });

  it("what apply writes is what the connection status reads as connected", async () => {
    const r = appRig();
    const keplerJs = join(root, "dist", "kepler.js"); // outside <data>\app, so it only has to exist
    mkdirSync(join(root, "dist"));
    writeFileSync(keplerJs, "");
    const plan = (client: "claude-code" | "claude-desktop") =>
      planConnection({
        client,
        action: "connect",
        keplerJs,
        nodeExe: "n",
        dataDir: r.dataDir,
        env: r.env,
      });
    expect(claudeCodeState(r.dataDir, r.env)).toBe("not_connected");
    await applyConnection((await plan("claude-code")).token);
    await applyConnection((await plan("claude-desktop")).token);
    expect(claudeCodeState(r.dataDir, r.env)).toBe("connected");
    expect(claudeDesktopState(r.dataDir, r.env)).toBe("connected");
  });

  it("a moved data folder moves the marketplace and installs the plugin again", async () => {
    const r = appRig();
    await applyConnection((await r.plan("claude-code", "connect")).token);
    const moved = join(root, "Kepler2");
    const plan = await planConnection({
      client: "claude-code",
      action: "connect",
      keplerJs: KEPLER_JS,
      nodeExe: "C:\\node\\node.exe",
      dataDir: moved,
      env: r.env,
    });
    await applyConnection(plan.token);
    // Removing the old marketplace uninstalled the plugin, so it is installed, not updated.
    expect(r.claudeCalls().slice(-3)).toEqual([
      ["plugin", "marketplace", "remove", "kepler"],
      ["plugin", "marketplace", "add", join(moved, "claude-plugin"), "--scope", "user"],
      ["plugin", "install", "kepler@kepler", "--scope", "user"],
    ]);
    const plugin = installed(r.claudeHome);
    expect(plugin?.enabled).toBe(true);
    expect(plugin?.content?.mcpServers.kepler.env.KEPLER_DATA_DIR).toBe(moved);
  });

  it("the status: old entries need reconnecting, a plugin turned off is not connected", async () => {
    const r = appRig();
    const keplerJs = join(root, "dist", "kepler.js");
    mkdirSync(join(root, "dist"));
    writeFileSync(keplerJs, "");
    writeLegacy(r, keplerJs);
    expect(claudeCodeState(r.dataDir, r.env)).toBe("out_of_date");
    await applyConnection(
      (
        await planConnection({
          client: "claude-code",
          action: "connect",
          keplerJs,
          nodeExe: "n",
          dataDir: r.dataDir,
          env: r.env,
        })
      ).token,
    );
    expect(claudeCodeState(r.dataDir, r.env)).toBe("connected");

    const settings = r.json(r.settings);
    settings.enabledPlugins["kepler@kepler"] = false;
    writeFileSync(r.settings, JSON.stringify(settings));
    expect(claudeCodeState(r.dataDir, r.env)).toBe("not_connected");
    // Connecting again only turns it back on.
    await applyConnection((await r.plan("claude-code", "connect")).token);
    expect(r.claudeCalls().at(-1)?.slice(0, 3)).toEqual(["plugin", "enable", "kepler@kepler"]);
  });

  it("a trailing separator on the data folder is dropped before it is quoted", async () => {
    const r = appRig();
    const [plugin] = planClaudeCode({
      claudeHome: r.claudeHome,
      nodeExe: "n",
      keplerJs: KEPLER_JS,
      dataDir: "C:\\Users\\me\\Kepler\\",
      platform: "win32",
    });
    if (plugin?.kind !== "plugin") throw new Error("no plugin change");
    const start = pluginHookCommands(plugin.after)[0] as string;
    expect(start.endsWith(' --data-dir "C:\\Users\\me\\Kepler"')).toBe(true);
  });

  it("--data-dir reaches the hook commands", async () => {
    const r = appRig();
    const { token } = await r.plan("claude-code", "connect");
    await applyConnection(token);
    const ours = pluginHookCommands(installed(r.claudeHome)?.content);
    expect(ours).toHaveLength(5);
    const q = process.platform === "win32" ? `"${r.dataDir}"` : `'${r.dataDir}'`;
    for (const c of ours) expect(c).toContain(` --data-dir ${q}`);
  });

  it("a plugin from before the handoff hooks is out of date, and still reads", async () => {
    const r = appRig();
    const { token } = await r.plan("claude-code", "connect");
    await applyConnection(token);
    const file = join(installed(r.claudeHome)?.installPath as string, "hooks", "hooks.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    delete saved.hooks.Stop;
    delete saved.hooks.PostToolUse;
    writeFileSync(file, JSON.stringify(saved));
    expect(claudeCodeState(r.dataDir, r.env)).toBe("out_of_date");
    expect(pluginHookCommands(installed(r.claudeHome)?.content)).toHaveLength(2);
    expect((await r.plan("claude-code", "connect")).token).toBeTruthy();
  });

  it("the hook uses the folder it was given, whatever KEPLER_DATA_DIR says", async () => {
    const given = freshDataDir();
    const decoy = freshDataDir();
    const store = openStore({ dataDir: given });
    const { saveMemory } = await import("../src/ops/memory.js");
    await saveMemory(store, "claude-desktop", {
      title: "Memory in the given folder",
      body: "B",
      pinned: true,
    });
    store.close();
    const r = runKepler(["hook", "session-start", "--data-dir", given], {
      dataDir: decoy,
      stdin: JSON.stringify({
        session_id: "abc123",
        cwd: given,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Memory in the given folder");
  });

  describe("a BOM and the file's own layout survive a rewrite", () => {
    const edit = async (r: ReturnType<typeof appRig>, text: string) => {
      writeFileSync(r.desktop, text);
      await applyConnection((await r.plan("claude-desktop", "connect")).token);
      return readFileSync(r.desktop);
    };
    const base = { globalShortcut: "Ctrl+Space", mcpServers: { other: { command: "x" } } };

    it("keeps a BOM, four-space indentation, CRLF line ends and a final newline", async () => {
      const r = appRig();
      const original = `\uFEFF${JSON.stringify(base, null, 4).replaceAll("\n", "\r\n")}\r\n`;
      const written = await edit(r, original);
      expect([...written.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = written.toString("utf8").slice(1);
      expect(text).toContain('\r\n    "mcpServers": {');
      expect(text).not.toMatch(/[^\r]\n/);
      expect(text.endsWith("}\r\n")).toBe(true);
      expect(JSON.parse(text).mcpServers.kepler.env.KEPLER_CLIENT).toBe("claude-desktop");
    });

    it("keeps tabs, and no BOM and no final newline when there were none", async () => {
      const r = appRig();
      const written = (await edit(r, JSON.stringify(base, null, "\t"))).toString("utf8");
      expect(written.codePointAt(0)).not.toBe(0xfeff);
      expect(written).toContain('\n\t"mcpServers": {');
      expect(written.endsWith("}")).toBe(true);
    });

    it("disconnect keeps the layout too", async () => {
      const r = appRig();
      const original = `\uFEFF${JSON.stringify(base, null, 4)}\n`;
      await edit(r, original);
      await applyConnection((await r.plan("claude-desktop", "disconnect")).token);
      expect(readFileSync(r.desktop, "utf8")).toBe(original);
    });

    it("the diff shows only the real change, not the new layout", async () => {
      const r = appRig();
      writeFileSync(r.desktop, `\uFEFF${JSON.stringify(base, null, 4)}\n`);
      const diff = (await r.plan("claude-desktop", "connect")).changes[0]?.diff as string;
      expect(diff.split("\n").some((l) => l.startsWith("-"))).toBe(false);
      expect(diff).not.toContain("globalShortcut");
    });
  });
});

describe("the frozen copy's place", () => {
  it("is not a development checkout, so the dev-data guard stays out of the way", () => {
    const script = join(
      tmpdir(),
      "Kepler",
      "app",
      "20261203-101500-abc1234",
      "x",
      "dist",
      "kepler.js",
    );
    expect(devCheckoutDataDir(script)).toBeNull();
    expect(
      devCheckoutDataDir(join(root, "app", "20261203-101500-abc1234", "dist", "kepler.js")),
    ).toBeNull();
  });
});

describe("pruneOldCopies", () => {
  const stamps = [
    "20261203-101500-aaaaaaa", // the new one
    "20261201-101500-bbbbbbb", // second newest
    "20261125-101500-ccccccc", // old, unreferenced
    "20261120-101500-ddddddd", // old, unreferenced
    "20261129-101500-eeeeeee", // 4 days old: too young
  ];
  const make = (app: string) => {
    for (const n of [...stamps, "notes"]) {
      mkdirSync(join(app, n, "dist"), { recursive: true });
      writeFileSync(join(app, n, "dist", "kepler.js"), "x");
    }
  };

  it("keeps the newest two, copies younger than 7 days and folders that are not copies; deletes the rest", () => {
    const app = join(root, "app");
    make(app);
    const removed = pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW });
    expect(removed.sort()).toEqual(
      [join(app, stamps[2] as string), join(app, stamps[3] as string)].sort(),
    );
    expect(readdirSync(app).sort()).toEqual(
      [stamps[0], stamps[1], stamps[4], "notes"].sort() as string[],
    );
  });

  it("skips a copy a config mentions, in any letter case or slash style", () => {
    const app = join(root, "app");
    make(app);
    const config = join(root, "cfg.json");
    writeFileSync(
      config,
      JSON.stringify({ p: join(app, stamps[2] as string, "dist").toUpperCase() }),
    );
    const removed = pruneOldCopies(app, join(app, stamps[0] as string), [config], { now: NOW });
    expect(removed).toEqual([join(app, stamps[3] as string)]);
    expect(existsSync(join(app, stamps[2] as string, "dist", "kepler.js"))).toBe(true);
  });

  // Windows refuses to delete a file another process holds open; macOS does not, and a running
  // program keeps its deleted files, so these two hold only on Windows.
  it.runIf(process.platform === "win32")(
    "leaves a copy with an open file inside completely intact",
    () => {
      const app = join(root, "app");
      make(app);
      const held = join(app, stamps[3] as string, "dist", "kepler.js");
      const fd = openSync(held, "r");
      try {
        const removed = pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW });
        expect(removed).toEqual([join(app, stamps[2] as string)]);
        expect(readFileSync(held, "utf8")).toBe("x");
        expect(existsSync(`${join(app, stamps[3] as string)}.deleting`)).toBe(false);
      } finally {
        closeSync(fd);
      }
      // Once nothing holds it, the next run deletes it.
      expect(pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW })).toEqual([
        join(app, stamps[3] as string),
      ]);
    },
  );

  it.runIf(process.platform === "win32")(
    "leaves a copy whole when a process has loaded a .node from it (process.dlopen)",
    () => {
      const prebuild = fileURLToPath(
        new URL(
          `../node_modules/better-sqlite3/prebuilds/${process.platform}-${process.arch}.node`,
          import.meta.url,
        ),
      );
      if (!existsSync(prebuild)) return; // no prebuild for this platform
      const app = join(root, "app");
      make(app);
      const copy = join(app, stamps[3] as string);
      const nativeDir = join(copy, "node_modules", "better-sqlite3", "prebuilds");
      mkdirSync(nativeDir, { recursive: true });
      const node = join(nativeDir, "loaded.node");
      copyFileSync(prebuild, node);
      // Loaded the way `kepler mcp` loads better-sqlite3: mapped into this process.
      try {
        process.dlopen({ exports: {} } as NodeJS.Module, node);
      } catch {
        // better-sqlite3 may refuse to initialise outside its own loader. The image is mapped either way.
      }
      const removed = pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW });
      expect(removed).toEqual([join(app, stamps[2] as string)]);
      expect(existsSync(node)).toBe(true);
      expect(existsSync(join(copy, "dist", "kepler.js"))).toBe(true);
      expect(existsSync(`${copy}.deleting`)).toBe(false);
    },
  );

  it("deletes a copy whose .node files nobody has open", () => {
    const app = join(root, "app");
    make(app);
    const nativeDir = join(app, stamps[3] as string, "node_modules", "x");
    mkdirSync(nativeDir, { recursive: true });
    writeFileSync(join(nativeDir, "idle.node"), "not loaded");
    const removed = pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW });
    expect(removed).toContain(join(app, stamps[3] as string));
  });

  it("finishes a .deleting folder an earlier run left behind", () => {
    const app = join(root, "app");
    make(app);
    const stale = join(app, `${stamps[3]}.deleting`);
    renameSync(join(app, stamps[3] as string), stale);
    pruneOldCopies(app, join(app, stamps[0] as string), [], { now: NOW });
    expect(existsSync(stale)).toBe(false);
  });
});

describe("the real copy", () => {
  it("pnpm deploy makes a copy that starts: its own doctor passes", {
    timeout: 300_000,
  }, async () => {
    const r = rig();
    const code = await runConnectCommand(
      "connect",
      [
        "claude-desktop",
        "--yes",
        "--config",
        r.desktop,
        "--data-dir",
        r.dataDir,
        "--app-root",
        r.appRoot,
      ],
      {
        env: r.env,
        out: (t) => void r.output.push(t),
        err: (t) => void r.errors.push(t),
        interactive: false,
      },
    );
    expect(r.errors.join("")).toBe("");
    expect(code).toBe(0);

    const copies = readdirSync(r.appRoot);
    expect(copies).toHaveLength(1);
    const dir = join(r.appRoot, copies[0] as string);
    const keplerJs = join(dir, "dist", "kepler.js");
    expect(existsSync(keplerJs)).toBe(true);
    expect(r.json(r.desktop).mcpServers.kepler.args).toEqual([keplerJs, "mcp"]);

    const doctor = spawnSync(process.execPath, [keplerJs, "doctor"], {
      env: { ...process.env, KEPLER_DATA_DIR: r.dataDir },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(doctor.status).toBe(0);
    expect(doctor.stdout).toContain("SQLite");
    expect(devCheckoutDataDir(keplerJs)).toBeNull();
  });
});

describe("the installed app (Kepler.exe acting as Node)", () => {
  const APP_EXE = "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\Kepler.exe";
  const KEPLER_JS = "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources\\kepler\\kepler.js";

  it("sets ELECTRON_RUN_AS_NODE in front of every hook and in the MCP entry", () => {
    const r = rig();
    const changes = planClaudeCode({
      claudeHome: r.claudeHome,
      nodeExe: APP_EXE,
      electronAsNode: true,
      keplerJs: KEPLER_JS,
      dataDir: "C:\\Users\\me\\Kepler",
      platform: "win32",
    });
    const plugin = changes.find((c) => c.kind === "plugin");
    if (plugin?.kind !== "plugin") throw new Error("no plugin change");
    const commands = pluginHookCommands(plugin.after);
    expect(commands).toHaveLength(5);
    for (const command of commands) {
      expect(command).toMatch(
        new RegExp(`^ELECTRON_RUN_AS_NODE=1 "${APP_EXE.replaceAll("\\", "\\\\")}" "`),
      );
      expect(command).toContain('kepler.js" hook');
    }
    const mcp = plugin.after?.mcpServers.kepler;
    expect(mcp?.command).toBe(APP_EXE);
    expect(mcp?.env).toEqual({
      ELECTRON_RUN_AS_NODE: "1",
      KEPLER_DATA_DIR: "C:\\Users\\me\\Kepler",
      KEPLER_CLIENT: "claude-code",
    });
  });

  it("Claude Desktop's entry sets it in env", () => {
    const r = rig();
    const [change] = planDesktop({
      configPath: r.desktop,
      nodeExe: APP_EXE,
      electronAsNode: true,
      keplerJs: KEPLER_JS,
      dataDir: "C:\\Users\\me\\Kepler",
    });
    if (change?.kind !== "file") throw new Error("no file change");
    expect(JSON.parse(change.after).mcpServers.kepler).toEqual({
      command: APP_EXE,
      args: [KEPLER_JS, "mcp"],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        KEPLER_DATA_DIR: "C:\\Users\\me\\Kepler",
        KEPLER_CLIENT: "claude-desktop",
      },
    });
  });

  it("what the app's Connect writes is read back as connected (the hook regex sees through the prefix)", async () => {
    const r = rig();
    const env = { ...r.env, KEPLER_DESKTOP_CONFIG: r.desktop };
    const keplerJs = join(root, "resources", "kepler", "kepler.js");
    mkdirSync(join(root, "resources", "kepler"), { recursive: true });
    writeFileSync(keplerJs, "");
    for (const client of ["claude-code", "claude-desktop"] as const) {
      const plan = await planConnection({
        client,
        action: "connect",
        keplerJs,
        nodeExe: APP_EXE,
        electronAsNode: true,
        dataDir: r.dataDir,
        env,
      });
      await applyConnection(plan.token);
    }
    expect(claudeCodeState(r.dataDir, env)).toBe("connected");
    expect(claudeDesktopState(r.dataDir, env)).toBe("connected");
    // The installed app's own status (R32) reads the same writes as its kepler.js.
    expect(claudeCodeState(r.dataDir, env, keplerJs)).toBe("connected");
    expect(claudeDesktopState(r.dataDir, env, keplerJs)).toBe("connected");
    expect(pluginHookCommands(installed(r.claudeHome)?.content)[0]).toContain(
      "ELECTRON_RUN_AS_NODE=1",
    );
  });

  it("`kepler connect` from the installed app points at its kepler.js in place: no frozen copy", async () => {
    const r = rig();
    const keplerJs = join(root, "resources", "kepler", "kepler.js");
    expect(
      await r.run("connect", ["claude-code", "--yes"], {
        repoRoot: null,
        installedKeplerJs: keplerJs,
        nodeExe: APP_EXE,
      }),
    ).toBe(0);
    expect(r.deployCalls()).toBe(0);
    expect(r.output.join("")).toContain(`Runs from:   ${keplerJs}`);
    const content = installed(r.claudeHome)?.content;
    expect(pluginHookCommands(content)[0]).toBe(
      `ELECTRON_RUN_AS_NODE=1 "${APP_EXE}" "${keplerJs}" hook session-start --data-dir "${r.dataDir}"`,
    );
    const entry = content?.mcpServers.kepler;
    expect(entry?.command).toBe(APP_EXE);
    expect(entry?.args).toEqual([keplerJs, "mcp"]);
    expect(entry?.env.ELECTRON_RUN_AS_NODE).toBe("1");
    // Still the first connect: automatic summarizing starts.
    const store = openStore({ dataDir: r.dataDir });
    const since = store.db
      .prepare("select value from meta where key = 'auto_summarize_since'")
      .get();
    store.close();
    expect(since).toBeDefined();
  });

  it("the installed kepler.js started with plain Node says to start it with Kepler.exe instead", async () => {
    const r = rig();
    expect(
      await r.run("connect", ["claude-code", "--yes"], {
        repoRoot: null,
        installedKeplerJs: null,
        installedAppExe: APP_EXE,
      }),
    ).toBe(1);
    const said = r.errors.join("");
    expect(said).toContain("started with Node");
    expect(said).toContain(`$env:ELECTRON_RUN_AS_NODE = "1"; & "${APP_EXE}" "`);
    expect(said).not.toContain("development checkout");
    expect(r.deployCalls()).toBe(0);
  });

  it("without a checkout and without the installed app it still refuses", async () => {
    const r = rig();
    expect(
      await r.run("connect", ["claude-code", "--yes"], {
        repoRoot: null,
        installedKeplerJs: null,
        installedAppExe: null,
      }),
    ).toBe(1);
    expect(r.errors.join("")).toContain("development checkout");
    expect(r.deployCalls()).toBe(0);
  });
});

describe("connectTargetFor", () => {
  const KEPLER_JS = "C:\\app\\resources\\kepler\\kepler.js";

  it("uses the app's own Kepler.exe, as Node, when main passes it", () => {
    expect(connectTargetFor(KEPLER_JS, { KEPLER_APP_EXE: "C:\\app\\Kepler.exe" })).toEqual({
      keplerJs: KEPLER_JS,
      nodeExe: "C:\\app\\Kepler.exe",
      electronAsNode: true,
    });
  });

  it("in development uses a real Node, without the flag", () => {
    const node = process.execPath;
    expect(connectTargetFor(KEPLER_JS, { KEPLER_NODE_EXE: node })).toEqual({
      keplerJs: KEPLER_JS,
      nodeExe: node,
    });
  });

  it("is null when there is no Node to use", () => {
    expect(connectTargetFor(KEPLER_JS, { PATH: "" })).toBeNull();
  });
});

describe("Git Bash, which Claude Code runs the hooks in", () => {
  const touch = (...parts: string[]) => {
    mkdirSync(join(root, ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(root, ...parts), "");
    return join(root, ...parts);
  };
  const MISSING = () => join(root, "missing", "bash.exe");

  it("is CLAUDE_CODE_GIT_BASH_PATH when set (null when that file is missing)", () => {
    const bash = touch("custom", "bash.exe");
    expect(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: bash })).toBe(bash);
    expect(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: MISSING() })).toBeNull();
  });

  it("is bin/bash.exe of the Git whose git.exe is on PATH, never a bare bash such as WSL's", () => {
    touch("Git", "cmd", "git.exe");
    touch("Git", "bin", "bash.exe");
    touch("System32", "bash.exe");
    const path = [join(root, "System32"), join(root, "Git", "cmd")].join(delimiter);
    expect(findGitBash({ PATH: path })).toBe(join(root, "Git", "bin", "bash.exe"));
    expect(findGitBash({ Path: join(root, "System32") })).toBeNull();
  });

  it.skipIf(process.platform !== "win32")(
    "connecting Claude Code without it shows a warning with the plan (CLI)",
    async () => {
      const r = rig();
      r.env.CLAUDE_CODE_GIT_BASH_PATH = MISSING();
      expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
      expect(r.output.join("")).toContain("Warning: Git Bash was not found.");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "connecting Claude Code without it shows a warning with the plan (app)",
    async () => {
      const r = rig();
      const plan = (gitBash: string) =>
        planConnection({
          client: "claude-code",
          action: "connect",
          keplerJs: join(root, "resources", "kepler", "kepler.js"),
          nodeExe: "C:\\app\\Kepler.exe",
          electronAsNode: true,
          dataDir: r.dataDir,
          env: { ...r.env, CLAUDE_CODE_GIT_BASH_PATH: gitBash },
        });
      expect((await plan(MISSING())).warnings).toEqual(["git_bash_missing"]);
      expect((await plan(r.env.CLAUDE_CODE_GIT_BASH_PATH as string)).warnings).toEqual([]);
    },
  );

  it("with it, or for Claude Desktop, there is no warning", async () => {
    const r = rig();
    expect(await r.run("connect", ["claude-code", "--yes"])).toBe(0);
    expect(r.output.join("")).not.toContain("Git Bash");
    r.output.length = 0;
    r.env.CLAUDE_CODE_GIT_BASH_PATH = MISSING();
    expect(await r.run("connect", ["claude-desktop", "--yes", "--config", r.desktop])).toBe(0);
    expect(r.output.join("")).toContain("Claude Desktop");
    expect(r.output.join("")).not.toContain("Git Bash");
  });
});

describe("connect after the rename from Loom", () => {
  it("moves the old data into the folder it wires before it writes anything there", async () => {
    const r = rig();
    const staging = join(root, "staging");
    openStore({ dataDir: staging }).close();
    mkdirSync(join(root, "Loom"));
    renameSync(join(staging, "kepler.db"), join(root, "Loom", "loom.db"));
    expect(existsSync(join(r.dataDir, "kepler.db"))).toBe(false);

    expect(await r.run("connect", ["claude-desktop", "--yes", "--config", r.desktop])).toBe(0);

    // The data folder holds the database (not just what Connect wrote), and Loom is as it was.
    expect(existsSync(join(r.dataDir, "kepler.db"))).toBe(true);
    expect(existsSync(join(root, "Loom", "loom.db"))).toBe(true);
    expect(readdirSync(root).filter((n) => n.includes(".pre-migration-"))).toEqual([]);
  });
});
