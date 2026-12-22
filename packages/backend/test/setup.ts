import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { setKeyStore } from "../src/ai/keys.js";

// Every temporary folder a test file makes (freshDataDir, mkdtemp in tests, children's own temp)
// goes under one per-file root, which is removed when the file ends (global-setup.ts sweeps what
// was still locked then). os.tmpdir() reads these
// variables each time it is called, so setting them here covers helpers and child processes alike.
// Windows runners may use an 8.3 alias in TEMP. Use the same long path as
// native file checks without relaxing attachment grant or symlink validation.
const base = process.platform === "win32" ? realpathSync.native(tmpdir()) : tmpdir();
const root = mkdtempSync(join(base, `kepler-test-${process.env.KEPLER_TEST_RUN ?? "adhoc"}-`));
for (const name of ["TEMP", "TMP", "TMPDIR"]) process.env[name] = root;

const removeRoot = (): void => {
  try {
    // A folder still held open (a database not closed) can fail: that is not a test failure.
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {}
};
afterAll(removeRoot);
process.on("exit", removeRoot); // a worker stopped before afterAll ran

// Never let a test touch the real credential store: in memory here, and off in the processes a
// test starts (they inherit the variable).
const keys = new Map<string, string>();
setKeyStore({
  get: (account) => keys.get(account) ?? null,
  set: (account, value) => void keys.set(account, value),
  delete: (account) => void keys.delete(account),
});
process.env.KEPLER_NO_KEYRING = "1";

// The detached workers the hooks start must not linger for 10 minutes after the test is over,
// holding the database files open.
process.env.KEPLER_WORKER_LINGER_MS = "0";

// Never let a test reach the real home folder: os.homedir() reads USERPROFILE on Windows and HOME
// elsewhere each time it is called, so this covers every default (~/Kepler, ~/.claude, Claude
// Code's usual install places) in this process and in the children it starts.
const fakeHome = mkdtempSync(join(root, "home-"));
process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;

// Never let a test resolve the real data folder (~/Kepler).
process.env.KEPLER_DATA_DIR = mkdtempSync(join(root, "data-"));

// Never let a test, or a worker or CLI a test starts (the environment is inherited), reach the
// real Claude files or run the real `claude`. A test that needs other values overrides these.
// KEPLER_CLAUDE_BIN is authoritative: a path that does not exist makes resolveClaudeBin return null.
process.env.KEPLER_CLAUDE_HOME = mkdtempSync(join(root, "claude-home-"));
// Claude Code's own override would point a default-env lookup at a real folder.
delete process.env.CLAUDE_CONFIG_DIR;
process.env.KEPLER_CLAUDE_BIN = join(root, "no-such-claude", "claude.exe");
process.env.KEPLER_DESKTOP_CONFIG = join(root, "desktop", "claude_desktop_config.json");
// The same for Codex: its config.toml and its session files (the sweep reads them).
process.env.KEPLER_CODEX_HOME = mkdtempSync(join(root, "codex-home-"));
// And for the other coding agents (Cursor, Copilot, Gemini CLI, Antigravity, Zed): their files live under it.
process.env.KEPLER_AGENTS_HOME = mkdtempSync(join(root, "agents-home-"));
