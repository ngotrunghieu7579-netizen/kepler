import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.js";
import { createHost } from "../src/host/host.js";
import { type ClaudeProbe, claudeStatus, setClaudePath } from "../src/ops-app-only/claude.js";
import { freshStore } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

describe("claudeStatus", () => {
  it("is not found when the program the environment names does not exist", async () => {
    const store = freshStore();
    const env = { KEPLER_CLAUDE_BIN: join(store.dataDir, "no-claude.exe") };
    expect(await claudeStatus(store, { env })).toEqual({
      found: false,
      path: null,
      chosen: false,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: null,
      cmdShim: false,
    });
  });

  it("says signed in when `claude auth status` does, and passes on nothing else it prints", async () => {
    const store = freshStore();
    const status = await claudeStatus(store, { env: { KEPLER_CLAUDE_BIN: FAKE } });
    expect(status).toEqual({
      found: true,
      path: FAKE,
      chosen: false,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: true,
      cmdShim: false,
    });
    // The fake prints an email and an org; neither may come back.
    expect(JSON.stringify(status)).not.toContain("example.com");
  });

  it("says signed out when `claude auth status` reports it, whatever the exit code", async () => {
    const store = freshStore();
    const env = { KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "logged_out" };
    expect(await claudeStatus(store, { env })).toMatchObject({ found: true, signedIn: false });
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
      run: async (_bin, runEnv) => {
        seen = runEnv;
        return { stdout: '{"loggedIn":true}', exitCode: 0 };
      },
    });
    expect(seen.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seen.Keep_Me).toBe("yes");
  });

  it("flags a .cmd install and never runs it, as the summarizer refuses it too", async () => {
    const store = freshStore();
    const shim = join(store.dataDir, "claude.cmd");
    const marker = join(store.dataDir, "shim-ran.txt");
    writeFileSync(
      shim,
      `@echo off
echo ran> "${marker}"
echo {"loggedIn":true}
`,
    );
    // The real resolution and the real probe: nothing is stubbed.
    const viaEnv = await claudeStatus(store, { env: { KEPLER_CLAUDE_BIN: shim } });
    expect(viaEnv).toEqual({
      found: true,
      path: shim,
      chosen: false,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: null,
      cmdShim: true,
    });
    writeFileSync(
      join(store.dataDir, "config.json"),
      JSON.stringify({ summarizer: { claudePath: shim } }),
    );
    const viaConfig = await claudeStatus(store, { env: {} });
    expect(viaConfig).toEqual({
      found: true,
      path: shim,
      chosen: true,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: null,
      cmdShim: true,
    });
    expect(existsSync(marker)).toBe(false);

    let probed = false;
    await claudeStatus(store, {
      env: { KEPLER_CLAUDE_BIN: shim },
      run: async () => {
        probed = true;
        return { stdout: '{"loggedIn":true}', exitCode: 0 };
      },
    });
    expect(probed).toBe(false);
  });

  it("answers through the host, reading the environment the host connects with", async () => {
    const store = freshStore();
    const host = createHost(store, {
      connect: {
        keplerJs: "C:\\kepler-test\\dist\\kepler.js",
        nodeExe: "C:\\kepler-test\\node.exe",
        env: { KEPLER_CLAUDE_BIN: FAKE, FAKE_CLAUDE_MODE: "logged_out" },
      },
    });
    expect(await host.handle({ id: 1, method: "claudeStatus", params: {} })).toEqual({
      id: 1,
      ok: true,
      result: {
        found: true,
        path: FAKE,
        chosen: false,
        desktopFound: false,
        codexFound: expect.any(Boolean),
        signedIn: false,
        cmdShim: false,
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
});

describe("setClaudePath (Locate claude.exe…)", () => {
  it("remembers a chosen claude.exe, which claudeStatus then finds and calls chosen", async () => {
    const store = freshStore();
    const exe = join(store.dataDir, "claude.exe");
    writeFileSync(exe, "");
    await setClaudePath(store, { path: exe }, async () => "2.1.336 (Claude Code)\n");
    expect(readConfig(store.dataDir).summarizer.claudePath).toBe(exe);
    const run: ClaudeProbe = async () => ({ stdout: '{"loggedIn":true}', exitCode: 0 });
    expect(await claudeStatus(store, { env: {}, run })).toEqual({
      found: true,
      path: exe,
      chosen: true,
      desktopFound: false,
      codexFound: expect.any(Boolean),
      signedIn: true,
      cmdShim: false,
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
    await expect(setClaudePath(store, { path: impostor }, async () => "1.0.0")).rejects.toThrow(
      /doesn't answer as Claude Code/,
    );
    await expect(setClaudePath(store, { path: impostor }, async () => null)).rejects.toThrow();
    // An empty file isn't a program: the real probe gets no answer.
    await expect(setClaudePath(store, { path: impostor })).rejects.toThrow();
    expect(readConfig(store.dataDir).summarizer.claudePath).toBeUndefined();
  });
});
