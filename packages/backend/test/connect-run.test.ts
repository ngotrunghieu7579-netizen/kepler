// The one-tap connect's back end (area 1, part 1): `claude` runs without blocking, failures as
// codes, locked files, kept backups, the real check after connecting, the runner and its status,
// the silent-repair rule, Claude Desktop's processes, and Git Bash.
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeLocation } from "../src/claude-paths.js";
import { findGitBash } from "../src/claude-paths.js";
import {
  BACKUPS_KEPT,
  claudeFailure,
  type FileChange,
  pruneBackups,
  runClaudeCommand,
  withLockRetry,
  writeFileForTest,
} from "../src/connect/apply.js";
import {
  type DesktopProcessDeps,
  isClaudeDesktopExe,
  msixAppId,
  type ProcessInfo,
  realDesktopProcessDeps,
  restartClaudeDesktop,
} from "../src/connect/desktop-process.js";
import {
  CONNECT_ACTIONS,
  CONNECT_MESSAGES,
  ConnectFailure,
  toConnectFailure,
} from "../src/connect/errors.js";
import { verifyMcpCommand } from "../src/connect/verify.js";
import { KeplerError } from "../src/errors.js";
import { createHost } from "../src/host/host.js";
import {
  type ConnectRun,
  createConnectRunner,
  silentRepairAllowed,
} from "../src/ops-app-only/connect.js";
import { freshDataDir, freshStore } from "./helpers.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-recorder.mjs", import.meta.url));
const KEPLER_JS = fileURLToPath(new URL("../dist/kepler.js", import.meta.url));
const fakeBin = { command: process.execPath, prefixArgs: [FAKE_CLAUDE] };
const fakeClaude: ClaudeLocation = {
  path: FAKE_CLAUDE,
  bin: fakeBin,
  source: "forced",
  shim: null,
};
const NOW = new Date(2026, 11, 8, 9, 0, 0);

const saved = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});

/** A temporary Claude home and Desktop config, and the fake claude's log. */
function sandbox() {
  const root = freshDataDir();
  const claudeHome = join(root, ".claude");
  mkdirSync(claudeHome, { recursive: true });
  writeFileSync(join(claudeHome, "settings.json"), "{}");
  const desktop = join(root, "desktop", "claude_desktop_config.json");
  mkdirSync(join(root, "desktop"), { recursive: true });
  writeFileSync(desktop, JSON.stringify({ mcpServers: { other: { command: "x" } } }, null, 2));
  const bash = join(root, "Git", "bin", "bash.exe");
  mkdirSync(join(root, "Git", "bin"), { recursive: true });
  writeFileSync(bash, "");
  const log = join(root, "claude-calls.log");
  process.env.FAKE_CLAUDE_LOG = log;
  const env = {
    LOCALAPPDATA: join(root, "AppData", "Local"),
    APPDATA: join(root, "AppData", "Roaming"),
    KEPLER_CLAUDE_HOME: claudeHome,
    KEPLER_DESKTOP_CONFIG: desktop,
    KEPLER_CODEX_HOME: join(root, ".codex"),
    KEPLER_CLAUDE_BIN: FAKE_CLAUDE,
    CLAUDE_CODE_GIT_BASH_PATH: bash,
  };
  return { root, claudeHome, desktop, env, log };
}

describe("claude runs without blocking (CF-2)", () => {
  it("the caller's timers keep firing while a slow claude runs", async () => {
    process.env.FAKE_CLAUDE_SLOW_MS = "600";
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const run = await runClaudeCommand(fakeBin, ["--version"]);
    clearInterval(timer);
    expect(run.ok).toBe(true);
    expect(ticks).toBeGreaterThanOrEqual(5);
  });

  it("a claude that takes too long is ended and reads as a timeout", async () => {
    process.env.FAKE_CLAUDE_SLOW_MS = "5000";
    const started = Date.now();
    const run = await runClaudeCommand(fakeBin, ["--version"], { timeoutMs: 300 });
    expect(run).toMatchObject({ ok: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe("failures are codes with one action (CF-6, CF-26)", () => {
  it("an old claude without `plugin` asks for an update; other failures ask to try again", () => {
    const old = claudeFailure(["plugin", "install", "kepler@kepler"], {
      ok: false,
      output: "error: unknown command 'plugin'",
      timedOut: false,
    });
    expect(old.info()).toEqual({ code: "claude_too_old", action: "update_claude_code" });
    const broken = claudeFailure(["plugin", "install"], {
      ok: false,
      output: "network down",
      timedOut: false,
    });
    expect(broken.info()).toEqual({ code: "claude_failed", action: "try_again" });
    expect(broken.detail).toBe("network down");
    const slow = claudeFailure(["plugin"], { ok: false, output: "", timedOut: true });
    expect(slow.code).toBe("claude_timeout");
  });

  it("anything thrown becomes a failure with a code", () => {
    expect(toConnectFailure(new KeplerError("config_changed", "x")).code).toBe("config_changed");
    expect(
      toConnectFailure(new KeplerError("invalid", "x", { code: "dev_build", action: "none" })).code,
    ).toBe("dev_build");
    const locked = Object.assign(new Error("EPERM: operation not permitted, open 'C:/x'"), {
      code: "EPERM",
      path: "C:/x",
    });
    expect(toConnectFailure(locked).info()).toEqual({
      code: "config_locked",
      action: "try_again",
      path: "C:/x",
    });
    const odd = toConnectFailure(new TypeError("boom"));
    expect(odd.code).toBe("unknown");
    expect(odd.detail).toContain("boom");
    // Every code has one plain sentence for the window, with no path or command in it.
    for (const code of Object.keys(CONNECT_ACTIONS) as (keyof typeof CONNECT_ACTIONS)[])
      expect(CONNECT_MESSAGES[code]).toMatch(/^[A-Z][^\\/`]*\.$/);
  });

  it("every code has exactly one action", () => {
    for (const action of Object.values(CONNECT_ACTIONS)) expect(typeof action).toBe("string");
    expect(new ConnectFailure("config_invalid", "x", { path: "C:\\a.json" }).info()).toEqual({
      code: "config_invalid",
      action: "open_file",
      path: "C:\\a.json",
    });
  });
});

describe("locked files and kept backups (CF-8, CF-30)", () => {
  const locked = () =>
    Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });

  it("a lock that lifts is retried; one that doesn't is thrown", async () => {
    let tries = 0;
    expect(
      await withLockRetry(() => {
        if (++tries < 3) throw locked();
        return "done";
      }, [1, 1, 1]),
    ).toBe("done");
    expect(tries).toBe(3);
    await expect(
      withLockRetry(() => {
        throw locked();
      }, [1, 1]),
    ).rejects.toThrow(/EPERM/);
    // Other errors are not retried.
    let other = 0;
    await expect(
      withLockRetry(() => {
        other++;
        throw new Error("boom");
      }, [1, 1]),
    ).rejects.toThrow("boom");
    expect(other).toBe(1);
  });

  const change = (path: string): FileChange => ({
    kind: "file",
    path,
    label: "Test",
    before: "{}",
    after: '{\n  "a": 1\n}\n',
    text: '{\n  "a": 1\n}\n',
  });

  it.skipIf(process.platform !== "win32")(
    "a read-only file isn't written; no temporary file or backup is left, and it says config_locked",
    async () => {
      const dir = freshDataDir();
      const path = join(dir, "config.json");
      writeFileSync(path, "{}");
      chmodSync(path, 0o444); // Windows refuses to replace a read-only file
      try {
        const error = await writeFileForTest(change(path), NOW, [1, 1]).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConnectFailure);
        expect((error as ConnectFailure).info()).toEqual({
          code: "config_locked",
          action: "try_again",
          path,
        });
        expect(readdirSync(dir)).toEqual(["config.json"]);
        expect(readFileSync(path, "utf8")).toBe("{}");
      } finally {
        chmodSync(path, 0o666);
      }
    },
  );

  it("a write keeps a backup of the old file", async () => {
    const dir = freshDataDir();
    const path = join(dir, "config.json");
    writeFileSync(path, "{}");
    const backup = await writeFileForTest(change(path), NOW);
    expect(backup).toMatch(/config\.json\.kepler-backup-20261208-090000$/);
    expect(readFileSync(backup as string, "utf8")).toBe("{}");
    expect(readFileSync(path, "utf8")).toContain('"a": 1');
  });

  it(`keeps the newest ${BACKUPS_KEPT} backups of a file`, () => {
    const dir = freshDataDir();
    const path = join(dir, "settings.json");
    writeFileSync(path, "{}");
    const names = [
      "settings.json.kepler-backup-20261201-100000",
      "settings.json.kepler-backup-20261202-100000",
      "settings.json.kepler-backup-20261203-100000",
      "settings.json.kepler-backup-20261203-100000-2",
      "settings.json.kepler-backup-20261203-100000-10",
    ];
    for (const n of names) writeFileSync(join(dir, n), "{}");
    writeFileSync(join(dir, "other.json.kepler-backup-20261201-100000"), "{}");
    pruneBackups(path);
    expect(readdirSync(dir).sort()).toEqual(
      [
        "other.json.kepler-backup-20261201-100000",
        "settings.json",
        "settings.json.kepler-backup-20261203-100000",
        "settings.json.kepler-backup-20261203-100000-10",
        "settings.json.kepler-backup-20261203-100000-2",
      ].sort(),
    );
  });
});

describe("the check after connecting (CF-3)", () => {
  it("a config that runs a program that isn't there is not connected", async () => {
    const result = await verifyMcpCommand({
      command: join(freshDataDir(), "gone", "Kepler.exe"),
      args: ["mcp"],
    });
    expect(result).toMatchObject({ ok: false, code: "program_missing" });
  });

  it("a program that exits at once fails", async () => {
    const result = await verifyMcpCommand({ command: process.execPath, args: ["-e", "0"] });
    expect(result).toMatchObject({ ok: false, code: "verify_failed" });
  });

  it("a child that dies mid-check doesn't crash the host, and isn't ended after it exited", async () => {
    // A fake child with no pid: nothing real can ever be ended. Its stdin fails as a pipe to a
    // dead process does (EPIPE, emitted later on the stream), and it exits at once.
    const child = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      signalCode: null;
      stdin: Writable;
      stdout: PassThrough;
      stderr: PassThrough;
    };
    const epipe = () => Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    child.pid = undefined;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({
      write(_chunk, _enc, done) {
        setImmediate(() => {
          child.exitCode = 1;
          child.emit("close", 1);
          done(epipe());
          // And once more after the child is gone, as Windows may report it late.
          setImmediate(() => child.stdin.emit("error", epipe()));
        });
      },
    });
    const kills: unknown[] = [];
    const result = await verifyMcpCommand(
      { command: "fake-kepler", args: ["mcp"] },
      { spawnChild: () => child as never, killTree: (c) => void kills.push(c) },
    );
    await new Promise((done) => setTimeout(done, 50));
    expect(result).toMatchObject({ ok: false, code: "verify_failed" });
    expect(kills).toEqual([]);
  });

  it("a program that never answers times out", async () => {
    const result = await verifyMcpCommand(
      { command: process.execPath, args: ["-e", "setTimeout(() => {}, 20000)"] },
      { timeoutMs: 500 },
    );
    expect(result).toMatchObject({ ok: false, code: "verify_timeout" });
  });

  it("Kepler's own MCP server answers the handshake and memory_stats", async () => {
    const result = await verifyMcpCommand(
      {
        command: process.execPath,
        args: [KEPLER_JS, "mcp"],
        env: { KEPLER_DATA_DIR: freshDataDir() },
      },
      { timeoutMs: 30_000 },
    );
    expect(result).toEqual({ ok: true });
  }, 40_000);
});

describe("the one tap: createConnectRunner", () => {
  let s: ReturnType<typeof sandbox>;
  beforeEach(() => {
    s = sandbox();
  });

  const runner = (
    over: Partial<Parameters<typeof createConnectRunner>[0]> = {},
    events: ConnectRun[] = [],
  ) =>
    createConnectRunner({
      store: freshStore(),
      target: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
      onChange: (run) => events.push(run),
      locate: async () => fakeClaude,
      registryGitDirs: async () => [],
      verify: {
        claudeCode: async () => ({ ok: true }),
        desktop: async () => ({ ok: true }),
      },
      now: () => NOW,
      ...over,
    });

  it("connects Claude Code and Claude Desktop, with progress, and says what to do next", async () => {
    const events: ConnectRun[] = [];
    const r = runner({ desktopRunning: async () => true }, events);
    const first = r.start();
    expect(first.state).toBe("running");
    // A second tap while it runs gets the same run, not a second one.
    expect(r.start().id).toBe(first.id);
    const done = await r.settled();
    expect(done?.state).toBe("done");
    const [code, desktop] = done?.clients ?? [];
    expect(code).toMatchObject({ client: "claude-code", state: "connected", next: "new_session" });
    expect(desktop).toMatchObject({
      client: "claude-desktop",
      state: "connected",
      next: "restart_desktop",
    });
    // Progress went through the steps, verify last.
    const steps = events.flatMap((e) => e.clients.map((c) => c.step)).filter(Boolean);
    expect(steps).toContain("install_plugin");
    expect(steps).toContain("write_config");
    expect(steps.at(-1)).toBe("verify");
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.kepler).toBeDefined();
    // The backup of Desktop's config is reported, so the window can name its folder.
    expect(desktop?.backupFolders).toEqual([join(s.root, "desktop")]);
  });

  it("without claude, Claude Code fails with claude_not_found and Desktop still connects", async () => {
    const r = runner({ locate: async () => null });
    r.start();
    const done = await r.settled();
    expect(done?.clients[0]).toMatchObject({
      client: "claude-code",
      state: "failed",
      failure: { code: "claude_not_found", action: "locate_claude" },
    });
    expect(done?.clients[1]?.state).toBe("connected");
  });

  it("a client that isn't on this PC is skipped, unless asked for by name", async () => {
    const env = { ...s.env, KEPLER_DESKTOP_CONFIG: join(s.root, "none", "config.json") };
    const r = createConnectRunner({
      store: freshStore(),
      target: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env },
      locate: async () => fakeClaude,
      registryGitDirs: async () => [],
      verify: { claudeCode: async () => ({ ok: true }), desktop: async () => ({ ok: true }) },
    });
    r.start();
    expect((await r.settled())?.clients[1]?.state).toBe("skipped");
    r.start({ clients: ["claude-desktop"] });
    expect((await r.settled())?.clients[0]?.failure?.code).toBe("desktop_not_found");
  });

  it("an old Claude Code reads as claude_too_old", async () => {
    process.env.FAKE_CLAUDE_OLD = "1";
    const r = runner();
    r.start({ clients: ["claude-code"] });
    expect((await r.settled())?.clients[0]?.failure).toEqual({
      code: "claude_too_old",
      action: "update_claude_code",
    });
  });

  it("a broken Desktop config fails with config_invalid and its path", async () => {
    writeFileSync(s.desktop, "{ not json");
    const r = runner();
    r.start({ clients: ["claude-desktop"] });
    expect((await r.settled())?.clients[0]?.failure).toEqual({
      code: "config_invalid",
      action: "open_file",
      path: s.desktop,
    });
  });

  it("a check that fails is not connected, and the status says out of date", async () => {
    const r = runner({
      verify: {
        claudeCode: async () => ({ ok: true }),
        desktop: async () => ({ ok: false, code: "program_missing", detail: "gone" }),
      },
    });
    r.start({ clients: ["claude-desktop"] });
    expect((await r.settled())?.clients[0]?.failure?.code).toBe("program_missing");
    const status = await r.status();
    expect(status.claudeDesktop).toMatchObject({ present: true, verified: false });
    expect(status.claudeDesktop.state).toBe("out_of_date");
  });

  it("the status reads what the run wrote as connected and matching this build", async () => {
    const r = runner();
    expect((await r.status()).claudeDesktop.state).toBe("not_connected");
    r.start();
    await r.settled();
    const status = await r.status();
    expect(status.claudeCode).toMatchObject({
      present: true,
      state: "connected",
      matches: true,
      claudePath: FAKE_CLAUDE,
      viaShim: false,
    });
    expect(status.claudeDesktop).toMatchObject({
      present: true,
      state: "connected",
      matches: true,
    });
    expect(status.run?.state).toBe("done");
  });

  it("registers Desktop after Code and preserves each client when reconnecting the other", async () => {
    const target = install();
    const r = runner({ target, desktopRunning: async () => true });
    r.start({ clients: ["claude-code"] });
    await r.settled();
    expect((await r.status()).claudeCode.state).toBe("connected");
    const plugins = join(s.claudeHome, "plugins", "installed_plugins.json");
    const [{ installPath }] = JSON.parse(readFileSync(plugins, "utf8")).plugins["kepler@kepler"];
    const codeConfig = join(installPath, ".mcp.json");
    const before = readFileSync(codeConfig, "utf8");

    r.start();
    expect((await r.settled())?.clients).toContainEqual(
      expect.objectContaining({
        client: "claude-desktop",
        state: "connected",
        next: "restart_desktop",
      }),
    );
    const desktop = readFileSync(s.desktop, "utf8");
    expect(JSON.parse(desktop).mcpServers.kepler).toMatchObject({
      command: target.nodeExe,
      args: [target.keplerJs, "mcp"],
      env: { ELECTRON_RUN_AS_NODE: "1", KEPLER_CLIENT: "claude-desktop" },
    });

    r.start({ clients: ["claude-desktop"] });
    await r.settled();
    expect(readFileSync(codeConfig, "utf8")).toBe(before);
    r.start({ clients: ["claude-code"] });
    await r.settled();
    expect(readFileSync(s.desktop, "utf8")).toBe(desktop);
  });

  it("connecting again changes nothing and says so", async () => {
    const r = runner();
    r.start();
    await r.settled();
    r.start();
    const again = await r.settled();
    expect(again?.clients.map((c) => [c.state, c.unchanged])).toEqual([
      ["connected", true],
      ["connected", true],
    ]);
  });

  it("a broken settings.json is a warning that names the file", async () => {
    const settingsPath = join(s.claudeHome, "settings.json");
    writeFileSync(settingsPath, "{ not json");
    const r = runner();
    r.start({ clients: ["claude-code"] });
    const [code] = (await r.settled())?.clients ?? [];
    // Whether `claude plugin` then copes is Claude Code's business (the fake one doesn't).
    expect(code).toMatchObject({ warnings: ["settings_unreadable"], settingsPath });
  });

  it("repair does nothing in a development build", async () => {
    expect(await runner().repair({ packaged: false })).toBeNull();
  });

  it("after an update that changes Kepler's entry but not its path, repair rewrites it without a tap", async () => {
    // The installed app: Kepler.exe and resources\kepler\kepler.js, both inside the install.
    const install = join(s.root, "Programs", "Kepler");
    mkdirSync(join(install, "resources", "kepler"), { recursive: true });
    const keplerJs = join(install, "resources", "kepler", "kepler.js");
    const exe = join(install, "Kepler.exe");
    writeFileSync(keplerJs, "");
    writeFileSync(exe, "");
    const r = createConnectRunner({
      store: freshStore(),
      target: { keplerJs, nodeExe: exe, electronAsNode: true, env: s.env },
      locate: async () => fakeClaude,
      registryGitDirs: async () => [],
      verify: { claudeCode: async () => ({ ok: true }), desktop: async () => ({ ok: true }) },
    });
    r.start({ clients: ["claude-desktop"] });
    await r.settled();
    expect((await r.status()).claudeDesktop.state).toBe("connected");
    // An older build wrote a different env: same kepler.js, so the files alone look connected.
    const config = JSON.parse(readFileSync(s.desktop, "utf8"));
    config.mcpServers.kepler.env.KEPLER_OLD = "1";
    writeFileSync(s.desktop, JSON.stringify(config, null, 2));
    const status = await r.status();
    expect(status.claudeDesktop).toMatchObject({ state: "out_of_date", matches: false });
    const repaired = await r.repair({ packaged: true });
    expect(repaired?.kind).toBe("repair");
    expect(repaired?.clients.map((c) => [c.client, c.state])).toEqual([
      ["claude-desktop", "connected"],
    ]);
    expect(
      JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.kepler.env.KEPLER_OLD,
    ).toBeUndefined();
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.other).toEqual({ command: "x" });
  });

  /** The installed app's Kepler.exe and kepler.js, inside one install folder. */
  const install = () => {
    const dir = join(s.root, "Programs", "Kepler");
    mkdirSync(join(dir, "resources", "kepler"), { recursive: true });
    const keplerJs = join(dir, "resources", "kepler", "kepler.js");
    const exe = join(dir, "Kepler.exe");
    writeFileSync(keplerJs, "");
    writeFileSync(exe, "");
    return { keplerJs, nodeExe: exe, electronAsNode: true, env: s.env };
  };

  it("never repoints the Claude apps at another data folder without a tap (A-I1)", async () => {
    const target = install();
    const options = {
      target,
      locate: async () => fakeClaude,
      registryGitDirs: async () => [],
      verify: {
        claudeCode: async () => ({ ok: true as const }),
        desktop: async () => ({ ok: true as const }),
      },
    };
    // The person's Kepler, on folder A, connected both apps.
    const a = createConnectRunner({ store: freshStore(), ...options });
    a.start();
    await a.settled();
    const before = readFileSync(s.desktop, "utf8");
    const dataA = JSON.parse(before).mcpServers.kepler.env.KEPLER_DATA_DIR;
    // The same install launched on folder B (a tester's KEPLER_DATA_DIR).
    const b = createConnectRunner({ store: freshStore(), ...options });
    expect((await b.status()).claudeDesktop.state).toBe("out_of_date");
    writeFileSync(s.log, "");
    expect(await b.repair({ packaged: true })).toBeNull();
    expect(readFileSync(s.desktop, "utf8")).toBe(before);
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.kepler.env.KEPLER_DATA_DIR).toBe(
      dataA,
    );
    expect(readFileSync(s.log, "utf8")).toBe("");
  });

  it("a repair never puts back an entry the person removed after it was planned (A-I1)", async () => {
    const target = install();
    let disconnectDesktop = false;
    const r = createConnectRunner({
      store: freshStore(),
      target,
      locate: async () => fakeClaude,
      registryGitDirs: async () => [],
      verify: {
        claudeCode: async () => {
          // While Claude Code is being repaired, the person disconnects Claude Desktop.
          if (disconnectDesktop) {
            const config = JSON.parse(readFileSync(s.desktop, "utf8"));
            delete config.mcpServers.kepler;
            writeFileSync(s.desktop, JSON.stringify(config, null, 2));
          }
          return { ok: true };
        },
        desktop: async () => ({ ok: true }),
      },
    });
    r.start();
    await r.settled();
    // An older build wrote a different env into both apps.
    const config = JSON.parse(readFileSync(s.desktop, "utf8"));
    config.mcpServers.kepler.env.KEPLER_OLD = "1";
    writeFileSync(s.desktop, JSON.stringify(config, null, 2));
    const pluginDir = (
      JSON.parse(readFileSync(join(s.claudeHome, "plugins", "installed_plugins.json"), "utf8"))
        .plugins["kepler@kepler"] as { installPath: string }[]
    )[0]?.installPath as string;
    const mcp = JSON.parse(readFileSync(join(pluginDir, ".mcp.json"), "utf8"));
    mcp.mcpServers.kepler.env.KEPLER_OLD = "1";
    writeFileSync(join(pluginDir, ".mcp.json"), JSON.stringify(mcp, null, 2));
    const status = await r.status();
    expect(status.claudeCode.state).toBe("out_of_date");
    expect(status.claudeDesktop.state).toBe("out_of_date");

    disconnectDesktop = true;
    const repaired = await r.repair({ packaged: true });
    expect(repaired?.clients.map((c) => [c.client, c.state])).toEqual([
      ["claude-code", "connected"],
      ["claude-desktop", "skipped"],
    ]);
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.kepler).toBeUndefined();
  });

  describe("old Claude Code entries beside the plugin are never removed without a tap", () => {
    /** The installed app, connected to Claude Code through its plugin, and a development checkout. */
    const installed = async () => {
      const install = join(s.root, "Programs", "Kepler");
      mkdirSync(join(install, "resources", "kepler"), { recursive: true });
      const keplerJs = join(install, "resources", "kepler", "kepler.js");
      const exe = join(install, "Kepler.exe");
      writeFileSync(keplerJs, "");
      writeFileSync(exe, "");
      const checkout = join(s.root, "repo", "packages", "backend", "dist", "kepler.js");
      mkdirSync(join(checkout, ".."), { recursive: true });
      writeFileSync(checkout, "");
      const r = createConnectRunner({
        store: freshStore(),
        target: { keplerJs, nodeExe: exe, electronAsNode: true, env: s.env },
        locate: async () => fakeClaude,
        registryGitDirs: async () => [],
        verify: { claudeCode: async () => ({ ok: true }), desktop: async () => ({ ok: true }) },
      });
      r.start({ clients: ["claude-code"] });
      await r.settled();
      expect((await r.status()).claudeCode.state).toBe("connected");
      writeFileSync(s.log, "");
      return { r, checkout };
    };
    const calls = () =>
      readFileSync(s.log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]);

    it("an old .claude.json entry that runs a development checkout", async () => {
      const { r, checkout } = await installed();
      const claudeJson = join(s.claudeHome, ".claude.json");
      const old = { command: process.execPath, args: [checkout, "mcp"], env: {} };
      const config = existsSync(claudeJson) ? JSON.parse(readFileSync(claudeJson, "utf8")) : {};
      config.mcpServers = { ...config.mcpServers, kepler: old };
      writeFileSync(claudeJson, JSON.stringify(config, null, 2));
      expect((await r.status()).claudeCode.state).toBe("out_of_date");

      expect(await r.repair({ packaged: true })).toBeNull();
      expect(calls().filter((a) => a[0] === "mcp")).toEqual([]);
      expect(JSON.parse(readFileSync(claudeJson, "utf8")).mcpServers.kepler).toEqual(old);
    });

    it("an old settings.json hook that runs a development checkout", async () => {
      const { r, checkout } = await installed();
      const settingsPath = join(s.claudeHome, "settings.json");
      const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
      const hook = {
        type: "command",
        command: `"${process.execPath}" "${checkout}" hook session-start`,
      };
      settings.hooks = { SessionStart: [{ hooks: [hook] }] };
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
      const before = readFileSync(settingsPath, "utf8");
      expect((await r.status()).claudeCode.state).toBe("out_of_date");

      expect(await r.repair({ packaged: true })).toBeNull();
      expect(readFileSync(settingsPath, "utf8")).toBe(before);
    });
  });
});

describe("the host's connect calls", () => {
  it("two applies at once both go through, one after the other", async () => {
    const s = sandbox();
    const store = freshStore();
    const host = createHost(store, {
      connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
    });
    const plan = async (client: string) =>
      (await host.handle({
        id: 1,
        method: "planConnection",
        params: { client, action: "connect" } as never,
      })) as { ok: true; result: { token: string } };
    const desktop = await plan("claude-desktop");
    const code = await plan("claude-code");
    const [a, b] = await Promise.all([
      host.handle({ id: 2, method: "applyConnection", params: { token: desktop.result.token } }),
      host.handle({ id: 3, method: "applyConnection", params: { token: code.result.token } }),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    host.close();
  });

  it("a failure keeps its code, action and file for the window", async () => {
    const s = sandbox();
    writeFileSync(s.desktop, "{ not json");
    const host = createHost(freshStore(), {
      connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
    });
    const planned = await host.handle({
      id: 1,
      method: "planConnection",
      params: { client: "claude-desktop", action: "connect" },
    });
    expect(planned).toMatchObject({
      ok: false,
      details: { code: "config_invalid", action: "open_file", path: s.desktop },
    });
    const expired = await host.handle({
      id: 2,
      method: "applyConnection",
      params: { token: "f".repeat(64) },
    });
    expect(expired).toMatchObject({
      ok: false,
      code: "not_found",
      details: { code: "plan_expired", action: "try_again" },
    });
    host.close();
  });

  describe("plan and apply send codes and one plain sentence; the detail goes to connect.log", () => {
    /** Raw text that must never reach the window. */
    const RAW =
      /position|JSON|Unexpected|Run this yourself|claude (mcp|plugin)|broken today|EEXIST|ENOTDIR|ZodError|invalid_value|\\|\//;
    const logOf = (dataDir: string) => {
      try {
        return readFileSync(join(dataDir, "logs", "connect.log"), "utf8");
      } catch {
        return "";
      }
    };
    type Failed = { ok: false; error: string; code: string; details: { code: string } };

    it("a broken config", async () => {
      const s = sandbox();
      writeFileSync(s.desktop, "{ not json");
      const store = freshStore();
      const host = createHost(store, {
        connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
      });
      const r = (await host.handle({
        id: 1,
        method: "planConnection",
        params: { client: "claude-desktop", action: "connect" },
      })) as Failed;
      expect(r.details.code).toBe("config_invalid");
      expect(r.error).not.toMatch(RAW);
      expect(logOf(store.dataDir)).toMatch(/config_invalid.*not valid JSON/);
      host.close();
    });

    it("a claude command that fails, and the plugin's files that can't be written", async () => {
      const s = sandbox();
      const store = freshStore();
      const host = createHost(store, {
        connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
      });
      const apply = async () => {
        const planned = (await host.handle({
          id: 1,
          method: "planConnection",
          params: { client: "claude-code", action: "connect" },
        })) as { ok: true; result: { token: string } };
        return (await host.handle({
          id: 2,
          method: "applyConnection",
          params: { token: planned.result.token },
        })) as Failed;
      };
      process.env.FAKE_CLAUDE_FAIL_PLUGIN = "1";
      const failed = await apply();
      expect(failed).toMatchObject({ ok: false, details: { code: "claude_failed" } });
      expect(failed.error).not.toMatch(RAW);
      expect(logOf(store.dataDir)).toContain("plugins are broken today");
      delete process.env.FAKE_CLAUDE_FAIL_PLUGIN;

      // A file where the plugin's folder goes: an fs error, not a ConnectFailure.
      rmSync(join(store.dataDir, "claude-plugin"), { recursive: true, force: true });
      writeFileSync(join(store.dataDir, "claude-plugin"), "");
      const blocked = await apply();
      expect(blocked).toMatchObject({
        ok: false,
        details: { code: "unknown", action: "try_again" },
      });
      expect(blocked.error).not.toMatch(RAW);
      expect(logOf(store.dataDir)).toMatch(/unknown/);
      host.close();
    });

    it("a call the back end can't read", async () => {
      const store = freshStore();
      const host = createHost(store, {
        connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: sandbox().env },
      });
      for (const [method, params] of [
        ["connectAll", { clients: ["nope"] }],
        ["planConnection", { client: "nope", action: "connect" }],
        ["applyConnection", {}],
      ] as const) {
        const r = (await host.handle({ id: 1, method, params: params as never })) as Failed;
        expect(r).toMatchObject({ ok: false, details: { code: "unknown" } });
        expect(r.error).not.toMatch(RAW);
      }
      host.close();
    });

    it("without anything to run Kepler with", async () => {
      const host = createHost(freshStore(), {});
      const r = (await host.handle({
        id: 1,
        method: "planConnection",
        params: { client: "claude-desktop", action: "connect" },
      })) as Failed;
      expect(r).toMatchObject({ ok: false, details: { code: "no_runtime" } });
      expect(r.error).not.toMatch(/Node\.js|kepler connect/);
    });

    it("the plan's warnings are codes, and settings_unreadable names the file", async () => {
      const s = sandbox();
      writeFileSync(join(s.claudeHome, "settings.json"), "{ not json");
      const host = createHost(freshStore(), {
        connect: {
          keplerJs: KEPLER_JS,
          nodeExe: process.execPath,
          env: { ...s.env, CLAUDE_CODE_GIT_BASH_PATH: join(s.root, "no-git", "bash.exe") },
        },
      });
      const r = (await host.handle({
        id: 1,
        method: "planConnection",
        params: { client: "claude-code", action: "connect" },
      })) as { ok: true; result: { warnings: string[]; settingsPath: string | null } };
      expect(r.result.warnings).toEqual(
        process.platform === "win32"
          ? ["settings_unreadable", "git_bash_missing"]
          : ["settings_unreadable"],
      );
      expect(r.result.settingsPath).toBe(join(s.claudeHome, "settings.json"));
      host.close();
    });
  });

  it("connectAll returns at once and its progress comes as connectRun events", async () => {
    const s = sandbox();
    const events: ConnectRun[] = [];
    const host = createHost(freshStore(), {
      connect: { keplerJs: KEPLER_JS, nodeExe: process.execPath, env: s.env },
      onConnectRun: (run) => events.push(run),
      connectRunner: {
        locate: async () => fakeClaude,
        registryGitDirs: async () => [],
        verify: { claudeCode: async () => ({ ok: true }), desktop: async () => ({ ok: true }) },
      },
    });
    const started = (await host.handle({ id: 1, method: "connectAll", params: {} })) as {
      ok: true;
      result: ConnectRun;
    };
    expect(started.result.state).toBe("running");
    await vi.waitFor(() => expect(events.at(-1)?.state).toBe("done"), { timeout: 20_000 });
    expect(events.at(-1)?.clients.map((c) => c.state)).toEqual(["connected", "connected"]);
    const current = (await host.handle({ id: 2, method: "connectRun", params: {} })) as {
      ok: true;
      result: ConnectRun;
    };
    expect(current.result.id).toBe(started.result.id);
    host.close();
  });
});

describe("silent repair after an update (CF-18)", () => {
  const dir = () => {
    const root = freshDataDir();
    const install = join(root, "Programs", "Kepler", "resources", "kepler");
    mkdirSync(install, { recursive: true });
    const keplerJs = join(install, "kepler.js");
    writeFileSync(keplerJs, "");
    return { root, install, keplerJs, dataDir: join(root, "Kepler") };
  };
  /** A change to nothing but Kepler's own entry in a JSON config. */
  const keplerChange = (path: string): FileChange => {
    const before = JSON.stringify({ mcpServers: { kepler: { command: "a" } } }, null, 2);
    const after = `${JSON.stringify({ mcpServers: { kepler: { command: "b" } } }, null, 2)}
`;
    return { kind: "file", path, label: "x", before, after, text: after };
  };

  it("is allowed only for an installed app whose entries point inside its own folders", () => {
    const d = dir();
    const base = {
      packaged: true,
      state: "out_of_date" as const,
      entryPaths: [d.keplerJs],
      entryDataDirs: [d.dataDir],
      installDirs: [d.install],
      dataDir: d.dataDir,
      changes: [keplerChange(join(d.root, "claude_desktop_config.json"))],
    };
    expect(silentRepairAllowed(base).allowed).toBe(true);
    // Every entry must save into this store's own folder (A-I1); a trailing slash doesn't matter.
    expect(silentRepairAllowed({ ...base, entryDataDirs: [`${d.dataDir}\\`] }).allowed).toBe(true);
    expect(
      silentRepairAllowed({ ...base, entryDataDirs: [d.dataDir, join(d.root, "sandbox")] }).allowed,
    ).toBe(false);
    expect(silentRepairAllowed({ ...base, entryDataDirs: [""] }).allowed).toBe(false);
    expect(silentRepairAllowed({ ...base, entryDataDirs: [] }).allowed).toBe(false);
    // Claude Code's old .claude.json entry goes through `claude mcp`, with no backup: never silent.
    const oldEntry = {
      kind: "mcp" as const,
      path: join(d.root, ".claude.json"),
      label: "x",
      before: { command: "a", args: [], env: {} },
      after: null,
    };
    expect(silentRepairAllowed({ ...base, changes: [oldEntry] }).allowed).toBe(false);
    expect(silentRepairAllowed({ ...base, packaged: false }).allowed).toBe(false);
    expect(silentRepairAllowed({ ...base, state: "connected" }).allowed).toBe(false);
    expect(silentRepairAllowed({ ...base, changes: [] }).allowed).toBe(false);
    // A development checkout's kepler.js, or a path that is gone, waits for the tap.
    const elsewhere = join(d.root, "repo", "dist", "kepler.js");
    mkdirSync(join(d.root, "repo", "dist"), { recursive: true });
    writeFileSync(elsewhere, "");
    expect(silentRepairAllowed({ ...base, entryPaths: [elsewhere] }).allowed).toBe(false);
    expect(silentRepairAllowed({ ...base, entryPaths: [join(d.install, "gone.js")] }).allowed).toBe(
      false,
    );
  });

  it("never when the plan would change more than Kepler's own entries", () => {
    const d = dir();
    const settings = join(d.root, "settings.json");
    const rewrite: FileChange = {
      kind: "file",
      path: settings,
      label: "Settings",
      before: '{\n  "model": "opus"\n}',
      after: '{\n  "model": "sonnet"\n}\n',
      text: '{\n  "model": "sonnet"\n}\n',
    };
    expect(
      silentRepairAllowed({
        packaged: true,
        state: "out_of_date",
        entryPaths: [d.keplerJs],
        entryDataDirs: [d.dataDir],
        installDirs: [d.install],
        dataDir: d.dataDir,
        changes: [rewrite],
      }).allowed,
    ).toBe(false);
  });
});

describe("Claude Desktop's processes (CF-19)", () => {
  const LOCAL = "C:\\Users\\me\\AppData\\Local";
  const env = { LOCALAPPDATA: LOCAL };
  const MSIX = "C:\\Program Files\\WindowsApps\\Claude_1.0.0.0_x64__pzs8sxrjxfjjc\\app\\claude.exe";
  const CLASSIC = `${LOCAL}\\AnthropicClaude\\app-1.0.0\\claude.exe`;
  const CODE = [
    "C:\\Users\\me\\.local\\bin\\claude.exe",
    `${LOCAL}\\Microsoft\\WinGet\\Links\\claude.exe`,
    `${LOCAL}\\AnthropicClaude\\app-1.0.0\\resources\\claude-code\\claude.exe`,
  ];

  it.skipIf(process.platform !== "win32")(
    "is told apart from Claude Code by its executable's path, never by name",
    () => {
      expect(isClaudeDesktopExe(MSIX, env)).toBe(true);
      expect(isClaudeDesktopExe(CLASSIC, env)).toBe(true);
      for (const path of CODE) expect(isClaudeDesktopExe(path, env)).toBe(false);
      expect(isClaudeDesktopExe(null, env)).toBe(false);
    },
  );

  /** Fake processes: the kill and the start are injected, so nothing real is ever ended or started. */
  const fakeDesktop = (
    opts: { stubborn?: boolean; comesBack?: boolean; canStart?: boolean } = {},
  ) => {
    const state = {
      procs: [
        { pid: 1, path: MSIX },
        { pid: 2, path: MSIX },
        { pid: 3, path: CODE[0] as string },
        { pid: 4, path: null },
      ] as ProcessInfo[],
      killed: [] as number[],
      started: [] as string[],
    };
    const deps: DesktopProcessDeps = {
      list: async () => state.procs,
      kill: async (pid) => {
        state.killed.push(pid);
        if (!opts.stubborn) state.procs = state.procs.filter((p) => p.pid !== pid);
      },
      launcher: async (exe) =>
        opts.canStart === false
          ? null
          : async () => {
              state.started.push(exe);
              if (opts.comesBack !== false) state.procs.push({ pid: 10, path: exe });
            },
    };
    return { state, deps };
  };
  const quick = { waitMs: 100, backMs: 100, pollMs: 10 };

  it.skipIf(process.platform !== "win32")(
    "restart ends only Desktop's processes, starts it from the same executable and sees it back",
    async () => {
      const { state, deps } = fakeDesktop();
      expect(await restartClaudeDesktop(deps, env, quick)).toEqual({ restarted: true });
      expect(state.killed).toEqual([1, 2]);
      expect(state.started).toEqual([MSIX]);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "restart tells apart not running, refused, can't start, won't close and didn't come back",
    async () => {
      const notRunning = fakeDesktop();
      notRunning.state.procs = [];
      expect(await restartClaudeDesktop(notRunning.deps, env, quick)).toEqual({
        restarted: false,
        reason: "not_running",
      });

      const refused = fakeDesktop();
      expect(await restartClaudeDesktop({ ...refused.deps, refused: true }, env, quick)).toEqual({
        restarted: false,
        reason: "refused",
      });
      expect(refused.state.killed).toEqual([]);
      // The real functions refuse outside the installed app (no KEPLER_APP_EXE), or in a sandbox.
      expect(realDesktopProcessDeps({}).refused).toBe(true);
      expect(
        realDesktopProcessDeps({ KEPLER_APP_EXE: "Kepler.exe", KEPLER_CLAUDE_HOME: "x" }).refused,
      ).toBe(true);

      // No way to start it again: nothing is ended.
      const noStart = fakeDesktop({ canStart: false });
      expect(await restartClaudeDesktop(noStart.deps, env, quick)).toEqual({
        restarted: false,
        reason: "cant_start",
      });
      expect(noStart.state.killed).toEqual([]);

      // The old processes stay: it is not started beside them.
      const stubborn = fakeDesktop({ stubborn: true });
      expect(await restartClaudeDesktop(stubborn.deps, env, quick)).toEqual({
        restarted: false,
        reason: "not_closed",
      });
      expect(stubborn.state.started).toEqual([]);

      const gone = fakeDesktop({ comesBack: false });
      expect(await restartClaudeDesktop(gone.deps, env, quick)).toEqual({
        restarted: false,
        reason: "not_back",
      });
      expect(gone.state.started).toEqual([MSIX]);
    },
  );

  it("the MSIX app id comes from the package's manifest, for the executable that ran", () => {
    // The real one's layout (Claude 18.54159, read on this PC): Identity's attributes each on a line.
    const manifest = `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10">
  <Identity
    Name="Claude"
    ProcessorArchitecture="x64"
    Publisher="CN=&quot;Anthropic, PBC&quot;, O=&quot;Anthropic, PBC&quot;, C=US"
    Version="18.54159.0.0" />
  <Applications>
    <Application Id="SshAskpass" Executable="app\\resources\\claude-ssh-askpass.exe" EntryPoint="Windows.FullTrustApplication">
    </Application>
    <Application Id="Claude" Executable="app\\Claude.exe" EntryPoint="Windows.FullTrustApplication">
    </Application>
  </Applications>
</Package>`;
    expect(msixAppId(MSIX, manifest)).toBe("Claude_pzs8sxrjxfjjc!Claude");
    // Another executable of the package, or a manifest that says nothing usable: no guess.
    expect(msixAppId(MSIX.replace("claude.exe", "other.exe"), manifest)).toBeNull();
    expect(msixAppId(MSIX, "<Package />")).toBeNull();
    expect(msixAppId(CLASSIC, manifest)).toBeNull();
  });
});

describe("Git Bash beyond PATH (CF-17)", () => {
  const bashIn = (dir: string) => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "bash.exe"), "");
    return join(dir, "bin", "bash.exe");
  };

  it("finds Git in Program Files, the user's own install, or the registry's folder", () => {
    const root = freshDataDir();
    const pf = join(root, "Program Files");
    expect(findGitBash({ PATH: "", ProgramFiles: pf })).toBeNull();
    expect(findGitBash({ PATH: "", ProgramFiles: pf })).toBeNull();
    const bash = bashIn(join(pf, "Git"));
    expect(findGitBash({ PATH: "", ProgramFiles: pf })).toBe(bash);
    const local = join(root, "Local");
    const own = bashIn(join(local, "Programs", "Git"));
    expect(findGitBash({ PATH: "", LOCALAPPDATA: local })).toBe(own);
    const reg = bashIn(join(root, "D", "Tools", "Git"));
    expect(findGitBash({ PATH: "" }, { registryGitDirs: [join(root, "D", "Tools", "Git")] })).toBe(
      reg,
    );
  });

  it("honours CLAUDE_CODE_GIT_BASH_PATH set in Claude Code's settings.json", () => {
    const bash = bashIn(join(freshDataDir(), "Git"));
    expect(findGitBash({ PATH: "" }, { settingsEnv: { CLAUDE_CODE_GIT_BASH_PATH: bash } })).toBe(
      bash,
    );
  });
});
