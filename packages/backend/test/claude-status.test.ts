import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.js";
import { createHost } from "../src/host/host.js";
import { type ClaudeProbe, claudeStatus, setClaudePath } from "../src/ops-app-only/claude.js";
import { freshStore } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

// Keep the sandbox override when supplying a custom environment on Macs with Claude installed.
const noDesktop = { KEPLER_DESKTOP_CONFIG: process.env.KEPLER_DESKTOP_CONFIG };

/** The fields every answer has that these tests don't look at. */
const QUIET = { desktopNeedsFirstStart: false, cmdShim: false, viaShim: false };

describe("claudeStatus", () => {
  it("is not found when the program the environment names does not exist", async () => {
    const store = freshStore();
    const env = { ...noDesktop, KEPLER_CLAUDE_BIN: join(store.dataDir, "no-claude.exe") };
    expect(await claudeStatus(store, { env })).toEqual({
      ...QUIET,
      found: false,
      path: null,
      chosen: false,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: null,
    });
  });

  it("says signed in when `claude auth status` does, and passes on nothing else it prints", async () => {
    const store = freshStore();
    const status = await claudeStatus(store, { env: { ...noDesktop, KEPLER_CLAUDE_BIN: FAKE } });
    expect(status).toEqual({
      ...QUIET,
      found: true,
      path: FAKE,
      chosen: false,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: true,
    });
    // The fake prints an email and an org; neither may come back.
    expect(JSON.stringify(status)).not.toContain("example.com");
  });

  it("says signed out when `claude auth status` reports it, whatever the exit code", async () => {
    const store = freshStore();
    const env = { KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "logged_out" };
    expect(await claudeStatus(store, { env })).toMatchObject({ found: true, signedIn: false });
  });

  it.each([
    ["the environment", { ANTHROPIC_API_KEY: "sk-test" }],
    ["the user's settings", { FAKE_CLAUDE_SETTINGS_KEY: "1" }],
  ])("tells a key in %s from being signed out: a summary never uses it (CF-41)", async (_, key) => {
    const store = freshStore();
    const env = { KEPLER_CLAUDE_BIN: FAKE, ...key };
    expect(
      await claudeStatus(store, { env: { ...env, FAKE_CLAUDE_MODE: "logged_out" } }),
    ).toMatchObject({ found: true, signedIn: false, keyOnly: true });
    // Signed in with a plan too: summaries use that.
    const both = await claudeStatus(store, { env });
    expect(both.signedIn).toBe(true);
    expect(both.keyOnly).toBeUndefined();
  });

  it("does not know when the answer cannot be read, or the run fails or hangs", async () => {
    const store = freshStore();
    const env = { KEPLER_CLAUDE_BIN: FAKE };
    const probe = (run: ClaudeProbe) => claudeStatus(store, { env, run });
    expect(await probe(async () => ({ stdout: "not json", exitCode: 0 }))).toMatchObject({
      found: true,
      signedIn: null,
    });
    expect(await probe(async () => ({ stdout: '{"other":1}', exitCode: 0 }))).toMatchObject({
      signedIn: null,
    });
    expect(await probe(async () => null)).toMatchObject({ found: true, signedIn: null });
    expect(
      await probe(async () => {
        throw new Error("spawn failed");
      }),
    ).toMatchObject({ found: true, signedIn: null });

    const hung = await claudeStatus(store, {
      env: { KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "hang_auth" },
      timeoutMs: 300,
    });
    expect(hung).toMatchObject({ found: true, signedIn: null });
  });

  it("runs it as the summarizer would: with the API-credential variables removed", async () => {
    const store = freshStore();
    let seen: Record<string, string | undefined> = {};
    const env = { KEPLER_CLAUDE_BIN: FAKE, ANTHROPIC_API_KEY: "sk-test", Keep_Me: "yes" };
    await claudeStatus(store, {
      env,
      run: async (_bin, runEnv, _timeout, args) => {
        if (args.includes("--setting-sources")) seen = runEnv;
        return { stdout: '{"loggedIn":true}', exitCode: 0 };
      },
    });
    expect(seen.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seen.Keep_Me).toBe("yes");
  });

  it("never runs a .cmd through cmd.exe: one it can't read counts as not found (CF-1, CF-13)", async () => {
    const store = freshStore();
    const shim = join(store.dataDir, "claude.cmd");
    const marker = join(store.dataDir, "shim-ran.txt");
    writeFileSync(shim, `@echo off\r\necho ran> "${marker}"\r\necho {"loggedIn":true}\r\n`);
    // The real resolution and the real probe: nothing is stubbed.
    expect(await claudeStatus(store, { env: { KEPLER_CLAUDE_BIN: shim } })).toMatchObject({
      found: false,
      path: null,
      signedIn: null,
      cmdShim: false,
    });
    expect(existsSync(marker)).toBe(false);
  });

  // npm's .cmd shims and the MSIX package exist only on Windows.
  it.runIf(process.platform === "win32")(
    "reads an npm shim in a folder with a space to what it wraps, and asks that (CF-1, CF-13)",
    async () => {
      const store = freshStore();
      const dir = join(store.dataDir, "John Smith", "npm");
      const cli = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
      mkdirSync(join(cli, ".."), { recursive: true });
      copyFileSync(FAKE, cli);
      const shim = join(dir, "claude.cmd");
      writeFileSync(
        shim,
        `@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`,
      );
      const status = await claudeStatus(store, { env: { KEPLER_CLAUDE_BIN: shim, PATH: "" } });
      expect(status).toMatchObject({ found: true, path: shim, viaShim: true, signedIn: true });
    },
  );

  it("runs `where claude` once, without blocking, and checks the usual places too (CF-20)", async () => {
    const store = freshStore();
    let calls = 0;
    const status = await claudeStatus(store, {
      env: {},
      locate: async () => {
        calls++;
        return null;
      },
    });
    expect(calls).toBe(1);
    expect(status.found).toBe(false);
  });

  it("answers through the host, reading the environment the host connects with", async () => {
    const store = freshStore();
    const host = createHost(store, {
      connect: {
        keplerJs: "C:\\kepler-test\\dist\\kepler.js",
        nodeExe: "C:\\kepler-test\\node.exe",
        env: { ...noDesktop, KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "logged_out" },
      },
    });
    expect(await host.handle({ id: 1, method: "claudeStatus", params: {} })).toEqual({
      id: 1,
      ok: true,
      result: {
        ...QUIET,
        found: true,
        path: FAKE,
        chosen: false,
        desktopFound: false,
        codexFound: expect.any(Boolean),
        signedIn: false,
      },
    });
  });
});

describe("claudeStatus: is Claude Desktop on this PC", () => {
  it("says so when one of its config files exists, and not when none does", async () => {
    const store = freshStore();
    const config = join(store.dataDir, "claude_desktop_config.json");
    const run: ClaudeProbe = async () => ({ stdout: '{"loggedIn":true}', exitCode: 0 });
    const env = { KEPLER_CLAUDE_BIN: FAKE, KEPLER_DESKTOP_CONFIG: config };
    expect((await claudeStatus(store, { env, run })).desktopFound).toBe(false);
    writeFileSync(config, "{}");
    expect((await claudeStatus(store, { env, run })).desktopFound).toBe(true);
    // Also when Claude Code itself isn't found.
    const noCode = { ...env, KEPLER_CLAUDE_BIN: join(store.dataDir, "none.exe") };
    expect(await claudeStatus(store, { env: noCode, run })).toMatchObject({
      found: false,
      desktopFound: true,
      codexFound: expect.any(Boolean),
    });
  });

  it.runIf(process.platform === "win32")(
    "counts an installed Desktop that has no config yet (CF-24)",
    async () => {
      const store = freshStore();
      const run: ClaudeProbe = async () => ({ stdout: '{"loggedIn":true}', exitCode: 0 });
      const local = join(store.dataDir, "local");
      const env = {
        KEPLER_CLAUDE_BIN: FAKE,
        LOCALAPPDATA: local,
        APPDATA: join(store.dataDir, "r"),
      };
      expect(await claudeStatus(store, { env, run })).toMatchObject({ desktopFound: false });
      // The MSIX package, never started: found, and it needs one start first.
      mkdirSync(join(local, "Packages", "Claude_pzs8sxrjxfjjc"), { recursive: true });
      expect(await claudeStatus(store, { env, run })).toMatchObject({
        desktopFound: true,
        desktopNeedsFirstStart: true,
      });
      // Started once: its data folder is there, though it wrote no config.
      mkdirSync(join(local, "Claude-Data", "claude_pzs8sxrjxfjjc"), { recursive: true });
      expect(await claudeStatus(store, { env, run })).toMatchObject({
        desktopFound: true,
        desktopNeedsFirstStart: false,
      });
    },
  );
});

describe("setClaudePath (Locate claude.exe…)", () => {
  it("remembers a chosen claude.exe, which claudeStatus then finds and calls chosen", async () => {
    const store = freshStore();
    const exe = join(store.dataDir, "claude.exe");
    writeFileSync(exe, "");
    await setClaudePath(store, { path: exe }, async () => "2.1.336 (Claude Code)\n", "win32");
    expect(readConfig(store.dataDir).summarizer.claudePath).toBe(exe);
    const run: ClaudeProbe = async () => ({ stdout: '{"loggedIn":true}', exitCode: 0 });
    expect(await claudeStatus(store, { env: noDesktop, run, locate: undefined })).toEqual({
      ...QUIET,
      found: true,
      path: exe,
      chosen: true,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: true,
    });
    await setClaudePath(store, { path: null });
    expect(readConfig(store.dataDir).summarizer.claudePath).toBeUndefined();
  });

  it("refuses a missing file, a relative path, anything that isn't claude*.exe, and a claude.exe that isn't Claude Code", async () => {
    const store = freshStore();
    const other = join(store.dataDir, "notepad.exe");
    const cmd = join(store.dataDir, "claude.cmd");
    const impostor = join(store.dataDir, "claude-other.exe");
    for (const f of [other, cmd, impostor]) writeFileSync(f, "");
    const claudeCode = async () => "2.1.336 (Claude Code)";
    for (const path of [join(store.dataDir, "gone.exe"), "claude.exe", other, cmd, store.dataDir])
      await expect(setClaudePath(store, { path }, claudeCode)).rejects.toThrow();
    await expect(
      setClaudePath(store, { path: impostor }, async () => "1.0.0", "win32"),
    ).rejects.toThrow(/doesn't answer as Claude Code/);
    await expect(setClaudePath(store, { path: impostor }, async () => null)).rejects.toThrow();
    // An empty file isn't a program: the real probe gets no answer.
    await expect(setClaudePath(store, { path: impostor })).rejects.toThrow();
    expect(readConfig(store.dataDir).summarizer.claudePath).toBeUndefined();
  });
});
