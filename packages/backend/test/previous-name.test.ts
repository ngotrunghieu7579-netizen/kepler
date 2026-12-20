// The rename from Loom to Kepler (2026-12-09): data in %USERPROFILE%\Loom moves to Kepler without loss,
// and connecting Kepler removes what the app wrote into Claude's and Codex's configs under its old name.
// Every path here is a temporary folder: nothing touches the real home, Claude or Codex.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyChange } from "../src/connect/apply.js";
import { planClaudeCode, planClaudeCodeDisconnect } from "../src/connect/claude-code.js";
import { planDesktop, planDesktopDisconnect } from "../src/connect/claude-desktop.js";
import { planCodex, planCodexDisconnect } from "../src/connect/codex.js";
import { openConnection } from "../src/db/connection.js";
import { openStore } from "../src/db/open.js";
import {
  foreignEntries,
  legacyPending,
  MIGRATION_MARKER,
  migrateLegacyDataDir,
  NotKeplersFolderError,
} from "../src/db/previous-name.js";
import { saveMemory } from "../src/ops/memory.js";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "kepler-legacy-"));
  roots.push(home);
  return home;
}

/** <home>\Loom the way the old app left it: loom.db with memories, backups, models, projects, frozen copies. */
async function makeLoomFolder(home: string, memories = 3): Promise<string> {
  const loom = join(home, "Loom");
  const staging = join(home, "staging");
  const store = openStore({ dataDir: staging });
  for (let i = 0; i < memories; i++) {
    await saveMemory(store, "claude-code", {
      title: `Memory ${i}`,
      body: `Body ${i} about tigers`,
    });
  }
  store.close(); // closing the last connection folds the -wal file in
  mkdirSync(loom);
  renameSync(join(staging, "kepler.db"), join(loom, "loom.db"));
  rmSync(staging, { recursive: true, force: true });
  writeFileSync(join(loom, "config.json"), '{"firstRunDone":true,"other":"kept"}\n');
  mkdirSync(join(loom, "backups"));
  writeFileSync(join(loom, "backups", "loom-20261204-213644-986.db"), "old backup");
  mkdirSync(join(loom, "projects", "Atlas"), { recursive: true });
  writeFileSync(join(loom, "projects", "Atlas", "notes.md"), "# notes\n");
  mkdirSync(join(loom, "models"));
  writeFileSync(join(loom, "models", "model.onnx"), "weights");
  mkdirSync(join(loom, "app", "stamp"), { recursive: true });
  mkdirSync(join(loom, "claude-plugin"));
  return loom;
}

function countMemories(file: string): number {
  const db = openConnection(file, { readonly: true });
  try {
    return (db.prepare("select count(*) as n from memory").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

describe("migrating the data folder from Loom to Kepler", () => {
  it("copies the folder, renames the database and the backups, and leaves Loom untouched", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home);
    const kepler = join(home, "Kepler");

    expect(legacyPending({ dataDir: kepler, home })).toEqual({
      kind: "copy",
      from: loom,
      to: kepler,
    });
    const result = await migrateLegacyDataDir({ dataDir: kepler, home });

    expect(result).toEqual({ kind: "copy", from: loom, memories: 3 });
    expect(countMemories(join(kepler, "kepler.db"))).toBe(3);
    expect(existsSync(join(kepler, "loom.db"))).toBe(false);
    // First run is reopened: it is where Connect is offered, and until then the clients still save into Loom.
    const config = JSON.parse(readFileSync(join(kepler, "config.json"), "utf8"));
    expect(config.firstRunDone).toBeUndefined();
    expect(config.other).toBe("kept");
    // ...while the original's settings are untouched.
    expect(readFileSync(join(loom, "config.json"), "utf8")).toContain("firstRunDone");
    expect(readFileSync(join(kepler, "projects", "Atlas", "notes.md"), "utf8")).toBe("# notes\n");
    expect(existsSync(join(kepler, "models", "model.onnx"))).toBe(true);
    // Old backups get the new prefix, or the app would not list them.
    expect(readdirSync(join(kepler, "backups"))).toEqual(["kepler-20261204-213644-986.db"]);
    // Frozen copies and the plugin folder are rebuilt by Connect, so they stay behind.
    expect(existsSync(join(kepler, "app"))).toBe(false);
    expect(existsSync(join(kepler, "claude-plugin"))).toBe(false);
    expect(JSON.parse(readFileSync(join(kepler, MIGRATION_MARKER), "utf8")).memories).toBe(3);

    // The original is exactly as it was, and no temporary folder is left.
    expect(countMemories(join(loom, "loom.db"))).toBe(3);
    expect(existsSync(join(loom, "backups", "loom-20261204-213644-986.db"))).toBe(true);
    expect(existsSync(join(loom, "app", "stamp"))).toBe(true);
    expect(readdirSync(home).filter((n) => n.startsWith("Kepler.migrating-"))).toEqual([]);

    // Running it again does nothing.
    expect(await migrateLegacyDataDir({ dataDir: kepler, home })).toEqual({ kind: "none" });
  });

  it("copies a database another process has open", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home, 2);
    const holder = openConnection(join(loom, "loom.db")); // the old app, still running
    try {
      holder
        .prepare(
          "insert into memory (id, title, body, kind, scope, source, pinned, created_at, updated_at) values ('x','Late','b','fact','general','user',0,'2026-12-09','2026-12-09')",
        )
        .run();
      const result = await migrateLegacyDataDir({ dataDir: join(home, "Kepler"), home });
      expect(result).toMatchObject({ kind: "copy", memories: 3 });
      expect(countMemories(join(home, "Kepler", "kepler.db"))).toBe(3);
    } finally {
      holder.close();
    }
  });

  it("keeps a Kepler folder that something created first (logs) aside instead of deleting it", async () => {
    const home = tempHome();
    await makeLoomFolder(home);
    const kepler = join(home, "Kepler");
    mkdirSync(join(kepler, "logs"), { recursive: true });
    writeFileSync(join(kepler, "logs", "a.log"), "x");

    await migrateLegacyDataDir({ dataDir: kepler, home });

    expect(countMemories(join(kepler, "kepler.db"))).toBe(3);
    const aside = readdirSync(home).find((n) => n.startsWith("Kepler.pre-migration-"));
    expect(aside).toBeDefined();
    expect(existsSync(join(home, aside as string, "logs", "a.log"))).toBe(true);
  });

  it("moves aside a folder holding only what Kepler itself writes there", async () => {
    const home = tempHome();
    await makeLoomFolder(home);
    const kepler = join(home, "Kepler");
    for (const dir of ["logs", "models", "electron"])
      mkdirSync(join(kepler, dir), { recursive: true });
    writeFileSync(join(kepler, "config.json"), "{}\n");
    writeFileSync(join(kepler, "kepler.db-wal"), "");

    await migrateLegacyDataDir({ dataDir: kepler, home });

    expect(countMemories(join(kepler, "kepler.db"))).toBe(3);
    expect(readdirSync(home).some((n) => n.startsWith("Kepler.pre-migration-"))).toBe(true);
  });

  it("never moves a folder that isn't Kepler's, such as a project checkout called kepler", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home);
    const kepler = join(home, "Kepler");
    mkdirSync(join(kepler, ".git"), { recursive: true });
    mkdirSync(join(kepler, "apps"));
    writeFileSync(join(kepler, "package.json"), "{}\n");
    mkdirSync(join(kepler, "logs")); // Memento's own, beside the project's

    const failure = migrateLegacyDataDir({ dataDir: kepler, home });
    await expect(failure).rejects.toBeInstanceOf(NotKeplersFolderError);
    await expect(failure).rejects.toThrow(
      /already holds files that aren't Memento's \(\.git, apps, package\.json\)/,
    );
    await expect(failure).rejects.toThrow(/Your Loom data is untouched/);

    // Nothing moved, nothing created, nothing left half-way.
    expect(readdirSync(kepler).sort()).toEqual([".git", "apps", "logs", "package.json"]);
    expect(readdirSync(home).filter((n) => n.startsWith("Kepler."))).toEqual([]);
    expect(countMemories(join(loom, "loom.db"))).toBe(3);
  });

  it("names only what isn't Kepler's, whatever its case", () => {
    const home = tempHome();
    const dir = join(home, "Kepler");
    mkdirSync(join(dir, "Logs"), { recursive: true });
    writeFileSync(join(dir, "Config.json"), "{}");
    writeFileSync(join(dir, "kepler.db-shm"), "");
    writeFileSync(join(dir, "README.md"), "# kepler");
    expect(foreignEntries(dir)).toEqual(["README.md"]);
    expect(foreignEntries(join(home, "missing"))).toEqual([]);
  });

  it("refuses to open an empty store beside data that has not been moved", async () => {
    const home = tempHome();
    await makeLoomFolder(home);
    const kepler = join(home, "Kepler");
    // openStore only guards the default folder of the real home, so check the rule it uses.
    expect(legacyPending({ dataDir: kepler, home })).not.toBeNull();
    // A data folder that holds loom.db and no kepler.db is refused outright, whatever the home.
    const dev = join(home, "dev-data");
    mkdirSync(dev);
    renameSync(join(home, "Loom", "loom.db"), join(dev, "loom.db"));
    expect(() => openStore({ dataDir: dev })).toThrow(/has not moved your data yet/);
    expect(existsSync(join(dev, "kepler.db"))).toBe(false);
  });

  it("leaves nothing behind and the original untouched when the copy fails", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home);
    // A database that is not one: the copy cannot be made.
    writeFileSync(join(loom, "loom.db"), "this is not a database");
    await expect(migrateLegacyDataDir({ dataDir: join(home, "Kepler"), home })).rejects.toThrow(
      /original data is untouched/,
    );
    expect(existsSync(join(home, "Kepler"))).toBe(false);
    expect(readdirSync(home).filter((n) => n.startsWith("Kepler."))).toEqual([]);
    expect(readFileSync(join(loom, "loom.db"), "utf8")).toBe("this is not a database");
  });

  it("two processes at once end with one complete Kepler folder", async () => {
    const home = tempHome();
    await makeLoomFolder(home);
    const kepler = join(home, "Kepler");
    const results = await Promise.allSettled([
      migrateLegacyDataDir({ dataDir: kepler, home, now: new Date("2026-12-09T10:00:00Z") }),
      migrateLegacyDataDir({ dataDir: kepler, home, now: new Date("2026-12-09T10:00:01Z") }),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(countMemories(join(kepler, "kepler.db"))).toBe(3);
    expect(readdirSync(home).filter((n) => n.startsWith("Kepler.migrating-"))).toEqual([]);
    // The one that finished second must not have moved the first one's folder aside.
    expect(readdirSync(home).filter((n) => n.startsWith("Kepler.pre-migration-"))).toEqual([]);
  });

  it("never renames anything inside the real Loom folder, even when a data folder points at it", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home);
    expect(legacyPending({ dataDir: loom, home })).toBeNull();
    expect(await migrateLegacyDataDir({ dataDir: loom, home })).toEqual({ kind: "none" });
    expect(existsSync(join(loom, "loom.db"))).toBe(true);
    expect(existsSync(join(loom, "kepler.db"))).toBe(false);
  });

  it("renames the database in place in any other data folder", async () => {
    const home = tempHome();
    const loom = await makeLoomFolder(home);
    const dev = join(home, "dev-data");
    mkdirSync(dev);
    renameSync(join(loom, "loom.db"), join(dev, "loom.db"));
    mkdirSync(join(dev, "backups"));
    writeFileSync(join(dev, "backups", "loom-20261204-213644-986.db"), "old backup");

    expect(await migrateLegacyDataDir({ dataDir: dev, home })).toEqual({
      kind: "rename",
      from: dev,
    });
    expect(existsSync(join(dev, "loom.db"))).toBe(false);
    expect(readdirSync(join(dev, "backups"))).toEqual(["kepler-20261204-213644-986.db"]);
    expect(countMemories(join(dev, "kepler.db"))).toBe(3);
    expect(() => openStore({ dataDir: dev }).close()).not.toThrow();
  });

  it("does nothing when there is no Loom data", async () => {
    const home = tempHome();
    expect(await migrateLegacyDataDir({ dataDir: join(home, "Kepler"), home })).toEqual({
      kind: "none",
    });
    expect(existsSync(join(home, "Kepler"))).toBe(false);
  });
});

// What the old app wrote: the three shapes of Claude Code and Desktop and Codex configs.
const OLD_MCP = {
  type: "stdio",
  command: "C:\\Users\\me\\AppData\\Local\\Programs\\Loom\\Loom.exe",
  args: ["C:\\Users\\me\\AppData\\Local\\Programs\\Loom\\resources\\loom\\loom.js", "mcp"],
  env: {
    ELECTRON_RUN_AS_NODE: "1",
    LOOM_DATA_DIR: "C:\\Users\\me\\Loom",
    LOOM_CLIENT: "claude-code",
  },
};
const OLD_HOOK =
  'ELECTRON_RUN_AS_NODE=1 "C:/Loom.exe" "C:/x/loom.js" hook session-start --data-dir "C:/Loom"';

function plan(home: string) {
  return {
    claudeHome: join(home, ".claude"),
    nodeExe: "C:\\K\\Kepler.exe",
    electronAsNode: true,
    keplerJs: "C:\\K\\resources\\kepler\\kepler.js",
    dataDir: join(home, "Kepler"),
    sandboxed: true,
  };
}

describe("connecting Kepler removes what the app wrote under its old name", () => {
  it("Claude Code: old hooks, the loom MCP entry and the loom@loom plugin", () => {
    const home = tempHome();
    const claudeHome = join(home, ".claude");
    mkdirSync(join(claudeHome, "plugins"), { recursive: true });
    writeFileSync(
      join(claudeHome, "settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [
                { type: "command", command: OLD_HOOK },
                { type: "command", command: "echo mine" },
              ],
            },
          ],
        },
        enabledPlugins: { "loom@loom": true, "loom@inline": true },
      }),
    );
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { loom: OLD_MCP, other: { command: "x" } } }),
    );
    mkdirSync(join(home, "legacy-plugin"));
    writeFileSync(
      join(claudeHome, "plugins", "installed_plugins.json"),
      JSON.stringify({
        plugins: {
          "loom@loom": [
            { scope: "user", installPath: join(home, "legacy-plugin"), version: "1.0.1" },
          ],
        },
      }),
    );
    writeFileSync(
      join(claudeHome, "plugins", "known_marketplaces.json"),
      JSON.stringify({
        loom: { source: { source: "directory", path: join(home, "Loom", "claude-plugin") } },
      }),
    );

    const changes = planClaudeCode(plan(home));

    const labels = changes.map((c) => c.label);
    // The old hook goes, the user's own hook stays.
    const settings = changes.find((c) => c.kind === "file" && c.label.includes("settings"));
    expect(settings && settings.kind === "file" ? settings.text : "").toContain("echo mine");
    expect(settings && settings.kind === "file" ? settings.text : "").not.toContain("loom.js");
    expect(changes.some((c) => c.kind === "mcp" && c.name === "loom" && c.after === null)).toBe(
      true,
    );
    expect(changes.some((c) => c.kind === "plugin" && c.legacy === true && c.after === null)).toBe(
      true,
    );
    // And Kepler's plugin gets installed.
    expect(changes.some((c) => c.kind === "plugin" && !c.legacy && c.after !== null)).toBe(true);
    expect(labels.join("\n")).not.toMatch(/loom@inline/);
    // The old marketplace's files in the Loom folder are never deleted by the plugin removal.
    const legacy = changes.find((c) => c.kind === "plugin" && c.legacy);
    expect(legacy).toBeDefined();
    mkdirSync(join(home, "Loom", "claude-plugin"), { recursive: true });
    writeFileSync(join(home, "Loom", "claude-plugin", "marker"), "x");
    // No `claude` available: it only drops files, which for a legacy change means none.
    if (legacy) applyChange(legacy, { claude: null, now: new Date() });
    expect(existsSync(join(home, "Loom", "claude-plugin", "marker"))).toBe(true);
  });

  it("Claude Code: a server called loom that is not the app's is left alone", () => {
    const home = tempHome();
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { loom: { command: "weaver", args: ["serve"] } } }),
    );
    const changes = planClaudeCodeDisconnect(plan(home));
    expect(changes.some((c) => c.kind === "mcp")).toBe(false);
  });

  it("Claude Desktop: mcpServers.loom becomes mcpServers.kepler, and nothing else changes", () => {
    const home = tempHome();
    const configPath = join(home, "claude_desktop_config.json");
    writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { loom: OLD_MCP, other: { command: "x" } }, theme: "dark" }),
    );
    const [change] = planDesktop({ ...plan(home), configPath });
    const after = JSON.parse(change && change.kind === "file" ? change.text : "{}");
    expect(Object.keys(after.mcpServers).sort()).toEqual(["kepler", "other"]);
    expect(after.theme).toBe("dark");
    expect(JSON.stringify(after)).not.toMatch(/loom/i);

    const [off] = planDesktopDisconnect({ configPath });
    const gone = JSON.parse(off && off.kind === "file" ? off.text : "{}");
    expect(Object.keys(gone.mcpServers).sort()).toEqual(["other"]);
  });

  it('Codex: a quoted [mcp_servers."loom"] header is recognised too', () => {
    const home = tempHome();
    const configPath = join(home, "config.toml");
    writeFileSync(
      configPath,
      ['[mcp_servers."loom"]', 'args = ["C:\\\\x\\\\loom.js", "mcp"]', ""].join("\n"),
    );
    const [change] = planCodex({ ...plan(home), configPath });
    expect(change?.text ?? "").not.toMatch(/mcp_servers\."?loom/);
    expect(change?.text ?? "").toContain("[mcp_servers.kepler]");
  });

  it("Codex: [mcp_servers.loom] goes, loom@loom is turned off, the user's tables stay", () => {
    const home = tempHome();
    const configPath = join(home, "config.toml");
    writeFileSync(
      configPath,
      [
        'model = "gpt"',
        "",
        '[plugins."loom@loom"]',
        "enabled = true",
        "",
        "[mcp_servers.loom]",
        'command = "C:\\\\Loom.exe"',
        'args = ["C:\\\\x\\\\loom.js", "mcp"]',
        "",
        "[mcp_servers.loom.env]",
        'LOOM_DATA_DIR = "C:\\\\Loom"',
        "",
        "[mcp_servers.other]",
        'command = "x"',
        "",
      ].join("\n"),
    );
    const [change] = planCodex({ ...plan(home), configPath });
    const text = change?.text ?? "";
    expect(text).not.toContain("[mcp_servers.loom");
    expect(text).toContain("[mcp_servers.kepler]");
    expect(text).toContain("[mcp_servers.other]");
    expect(text).toMatch(/\[plugins\."loom@loom"\]\r?\nenabled = false/);
    expect(text.match(/\[mcp_servers\.kepler\]/g)).toHaveLength(1);

    const [off] = planCodexDisconnect({ configPath });
    expect(off?.text ?? "").not.toContain("[mcp_servers.loom");
  });
});
