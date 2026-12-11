// G-2: what the uninstaller runs (apps/desktop/build/installer.nsh): the installed app's own
// `kepler disconnect <client> --yes` for each client, honouring KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG,
// KEPLER_CODEX_HOME and KEPLER_CLAUDE_BIN. Here on a sandbox: connected as the installed app would be,
// then disconnected through the built kepler.js, as the uninstaller starts it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runConnectCommand } from "../src/connect/command.js";
import { KEPLER_JS } from "./cli.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-recorder.mjs", import.meta.url));
const INSTALLED_KEPLER_JS =
  "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources\\kepler\\kepler.js";
const INSTALLED_EXE = "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\Kepler.exe";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "kepler-uninstall-"));
  roots.push(root);
  const claudeHome = join(root, ".claude");
  const desktop = join(root, "desktop", "claude_desktop_config.json");
  const gitBash = join(root, "Git", "bin", "bash.exe");
  mkdirSync(claudeHome, { recursive: true });
  mkdirSync(join(root, "desktop"), { recursive: true });
  mkdirSync(join(root, "Git", "bin"), { recursive: true });
  writeFileSync(gitBash, "");
  writeFileSync(join(claudeHome, "settings.json"), "{}\n");
  writeFileSync(
    desktop,
    `${JSON.stringify({ mcpServers: { other: { command: "x" } } }, null, 2)}\n`,
  );
  const env: Record<string, string> = {
    KEPLER_CLAUDE_HOME: claudeHome,
    KEPLER_DESKTOP_CONFIG: desktop,
    KEPLER_CODEX_HOME: join(root, ".codex"),
    KEPLER_CLAUDE_BIN: FAKE_CLAUDE,
    FAKE_CLAUDE_LOG: join(root, "claude-calls.log"),
    CLAUDE_CODE_GIT_BASH_PATH: gitBash,
  };
  const connect = (client: string) =>
    runConnectCommand("connect", [client, "--yes"], {
      env,
      out: () => {},
      err: () => {},
      interactive: false,
      nodeExe: INSTALLED_EXE,
      home: root,
      platform: "win32",
      repoRoot: null,
      installedKeplerJs: INSTALLED_KEPLER_JS,
    });
  /** What the uninstaller runs, with Node standing in for Kepler.exe acting as Node. */
  const uninstallDisconnect = (client: string) =>
    spawnSync(process.execPath, [KEPLER_JS, "disconnect", client, "--yes"], {
      // The child's os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
      env: { ...process.env, ...env, USERPROFILE: root, HOME: root },
      encoding: "utf8",
      timeout: 60_000,
    });
  return { root, desktop, env, connect, uninstallDisconnect };
}

describe("the uninstaller's disconnect (G-2)", () => {
  it("takes Kepler out of Claude Desktop's config and keeps the rest", async () => {
    const s = sandbox();
    expect(await s.connect("claude-desktop")).toBe(0);
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers.kepler.command).toBe(
      INSTALLED_EXE,
    );

    const r = s.uninstallDisconnect("claude-desktop");
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(s.desktop, "utf8")).mcpServers).toEqual({
      other: { command: "x" },
    });
  });

  it("uninstalls Claude Code's kepler@kepler plugin through the given claude", async () => {
    const s = sandbox();
    expect(await s.connect("claude-code")).toBe(0);
    const r = s.uninstallDisconnect("claude-code");
    expect(r.status).toBe(0);
    const calls = readFileSync(s.env.FAKE_CLAUDE_LOG as string, "utf8");
    expect(calls).toContain('"uninstall","kepler@kepler"');
    expect(existsSync(join(s.root, "Kepler", "claude-plugin"))).toBe(false);
  });

  it("answers 0 and changes nothing for a client that isn't connected", () => {
    const s = sandbox();
    const before = readFileSync(s.desktop, "utf8");
    for (const client of ["claude-code", "claude-desktop", "codex"]) {
      expect(s.uninstallDisconnect(client).status).toBe(0);
    }
    expect(readFileSync(s.desktop, "utf8")).toBe(before);
  });
});
