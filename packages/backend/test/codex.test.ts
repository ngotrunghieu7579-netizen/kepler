// Codex support (2026-12-08): its client name, its rollout files read as transcripts, the sweep
// and capture of Codex sessions, and `kepler connect codex` editing config.toml.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureSession, repairSessionTitle, scanStoredSession } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import {
  codexKeplerScript,
  codexPluginEnabled,
  planCodex,
  planCodexDisconnect,
} from "../src/connect/codex.js";
import { codexState } from "../src/connect/status.js";
import { migrate } from "../src/db/migrate.js";
import { withGists, withSummaryStates } from "../src/jobs/summary-state.js";
import { callerFor } from "../src/mcp/server.js";
import { listSessionRows, updateSession, writeSessionSummary } from "../src/ops/sessions.js";
import { codexEntryToClaude } from "../src/transcripts/codex.js";
import { sessionCommits } from "../src/transcripts/commits.js";
import { condense } from "../src/transcripts/condense.js";
import { readTranscriptMeta } from "../src/transcripts/read.js";
import { freshDataDir, freshStore } from "./helpers.js";

const ROLLOUT = join(import.meta.dirname, "fixtures", "transcripts", "codex-rollout.jsonl");
const ID = "01b00000-0000-7000-8000-000000000001";

/** Puts a rollout at <sessions>/2026/12/01/rollout-…-<id>.jsonl, with the id (and source) rewritten. */
function placeRollout(
  sessionsDir: string,
  id: string,
  opts: { subagent?: boolean; imported?: boolean } = {},
): string {
  const day = join(sessionsDir, "2026", "12", "01");
  mkdirSync(day, { recursive: true });
  let text = readFileSync(ROLLOUT, "utf8").replaceAll(ID, id);
  if (opts.subagent)
    text = text.replace(
      '"source":"vscode"',
      '"source":{"subagent":{"thread_spawn":{"parent_thread_id":"x","depth":1}}}',
    );
  if (opts.imported) text = text.replaceAll('"turn_id":"t1"', '"turn_id":"external-import-turn-1"');
  const file = join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`);
  writeFileSync(file, text);
  return file;
}

describe("Codex as a client", () => {
  it("is recognized by the name it connects with, over KEPLER_CLIENT", () => {
    expect(callerFor("codex-mcp-client", { KEPLER_CLIENT: "claude-code" })).toBe("codex");
    expect(callerFor("something-new", { KEPLER_CLIENT: "codex" })).toBe("codex");
  });
});

describe("reading a Codex rollout", () => {
  it("finds its id, folder, times and the first thing the person typed", () => {
    const meta = readTranscriptMeta(ROLLOUT);
    expect(meta).toMatchObject({
      sessionId: ID,
      cwd: "C:\\Work\\codex-demo",
      firstAt: "2026-12-01T10:00:03.000Z",
      lastAt: "2026-12-01T10:00:07.000Z",
      title: "Add a dark mode toggle to the settings page",
      entries: 12,
    });
  });

  it("condenses to what was said and done, without injected text, reasoning or repeats", () => {
    const { text } = condense(ROLLOUT);
    expect(text).toBe(
      [
        "User: Add a dark mode toggle to the settings page",
        "→ shell(rg toggle src)",
        "← src/settings.tsx: no matches",
        "Claude: I added the toggle.",
      ].join("\n"),
    );
  });
});

describe("sweeping and capturing Codex sessions", () => {
  it("links spawned threads on capture and restores the link from a stored copy", () => {
    const store = freshStore();
    const dir = freshDataDir();
    const child = "01b00000-0000-7000-8000-000000000002";
    placeRollout(dir, ID);
    const file = placeRollout(dir, child, { subagent: true });
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace('"parent_thread_id":"x"', `"parent_thread_id":"${ID}"`),
    );
    expect(sweep(store, { projectsDir: freshDataDir(), codexSessionsDir: dir }).queued).toBe(2);
    captureSession(store, { sessionId: child, client: "codex" }, { codexSessionsDir: dir });
    const link = store.db.prepare("select parent_session_id from session_parent where id = ?");
    expect(link.get(child)).toEqual({ parent_session_id: ID });
    store.db.exec("delete from session_parent");
    scanStoredSession(store, child);
    const rows = withGists(store.db, withSummaryStates(store.db, listSessionRows(store, "user")));
    expect(rows).toMatchObject([{ id: child, parentSessionId: ID }]);
    expect(link.get(child)).toEqual({ parent_session_id: ID });
  });

  it("captures a native session as a Codex session, and skips unlinked subagent threads and imports", () => {
    const store = freshStore();
    const sessionsDir = join(freshDataDir(), "codex-sessions");
    const projectsDir = join(freshDataDir(), "claude-projects");
    mkdirSync(projectsDir, { recursive: true });
    placeRollout(sessionsDir, ID);
    placeRollout(sessionsDir, "01b00000-0000-7000-8000-000000000002", { subagent: true });
    placeRollout(sessionsDir, "01b00000-0000-7000-8000-000000000003", { imported: true });

    expect(sweep(store, { projectsDir, codexSessionsDir: sessionsDir })).toEqual({ queued: 1 });
    const job = store.db
      .prepare("select payload from job where kind = 'capture_session'")
      .get() as {
      payload: string;
    };
    expect(JSON.parse(job.payload)).toEqual({ sessionId: ID, client: "codex" });

    captureSession(store, { sessionId: ID, client: "codex" }, { codexSessionsDir: sessionsDir });
    const row = store.db
      .prepare("select client, cwd, title, transcript_path from session where id = ?")
      .get(ID) as { client: string; cwd: string; title: string; transcript_path: string };
    expect(row).toEqual({
      client: "codex",
      cwd: "C:\\Work\\codex-demo",
      title: "Add a dark mode toggle to the settings page",
      transcript_path: join("transcripts", `${ID}.jsonl`),
    });
    // Stored as it is: the stored copy is the rollout, byte for byte.
    expect(readFileSync(join(store.dataDir, row.transcript_path), "utf8")).toBe(
      readFileSync(ROLLOUT, "utf8"),
    );
    // Unchanged since the capture: the next sweep queues nothing new.
    store.db.prepare("delete from job").run();
    expect(sweep(store, { projectsDir, codexSessionsDir: sessionsDir }).queued).toBe(0);
  });
});

describe("kepler connect codex", () => {
  const CONFIG = [
    'model = "gpt-test"',
    "",
    "[marketplaces.kepler]",
    'source_type = "local"',
    "",
    '[plugins."kepler@kepler"]',
    "enabled = true",
    "",
    "[mcp_servers.other]",
    'command = "other.exe"',
    "",
  ].join("\r\n");
  const input = (configPath: string) => ({
    configPath,
    nodeExe: "C:\\Program Files\\Kepler\\Kepler.exe",
    electronAsNode: true,
    keplerJs: "C:\\Program Files\\Kepler\\resources\\kepler\\kepler.js",
    dataDir: "C:\\Users\\me\\Kepler",
  });

  it("adds Kepler's own server, turns off the plugin copy, and keeps every other line", () => {
    const path = join(freshDataDir(), "config.toml");
    writeFileSync(path, CONFIG);
    const [change] = planCodex(input(path));
    if (!change) throw new Error("expected a change");
    const after = change.text;
    expect(after.startsWith('model = "gpt-test"\r\n\r\n[marketplaces.kepler]\r\n')).toBe(true);
    expect(after).toContain('[plugins."kepler@kepler"]\r\nenabled = false\r\n');
    expect(after).toContain('[mcp_servers.other]\r\ncommand = "other.exe"\r\n');
    expect(after).toContain(
      '[mcp_servers.kepler]\r\ncommand = "C:\\\\Program Files\\\\Kepler\\\\Kepler.exe"\r\n',
    );
    expect(after).toContain('KEPLER_CLIENT = "codex"');
    expect(codexKeplerScript(after)).toBe(
      "C:\\Program Files\\Kepler\\resources\\kepler\\kepler.js",
    );
    expect(codexPluginEnabled(after)).toBe(false);

    // Connecting again changes nothing.
    writeFileSync(path, after);
    expect(planCodex(input(path))).toEqual([]);

    // A reconnect keeps per-tool settings the user added under Kepler's server.
    const tools = `${after}\r\n[mcp_servers.kepler.tools.memory_save]\r\napproval_mode = "approve"\r\n`;
    writeFileSync(path, tools);
    const [again] = planCodex({ ...input(path), keplerJs: "D:\\kepler.js" });
    expect(again?.text).toContain(
      '[mcp_servers.kepler.tools.memory_save]\r\napproval_mode = "approve"',
    );
    expect(again?.text.match(/\[mcp_servers\.kepler\]/g)).toHaveLength(1);
    expect(codexKeplerScript(again?.text ?? "")).toBe("D:\\kepler.js");

    // Disconnect takes Kepler's tables out and nothing else.
    const [off] = planCodexDisconnect({ configPath: path });
    expect(off?.text).not.toContain("mcp_servers.kepler");
    expect(off?.text).toContain("[mcp_servers.other]");
    expect(off?.text).toContain('[plugins."kepler@kepler"]\r\nenabled = false');
  });

  /** What connect, then disconnect, make of a config.toml. */
  const roundTrip = (text: string) => {
    const path = join(freshDataDir(), "config.toml");
    writeFileSync(path, text);
    const connected = planCodex(input(path))[0]?.text ?? text;
    writeFileSync(path, connected);
    expect(planCodex(input(path))).toEqual([]); // connecting again changes nothing
    const disconnected = planCodexDisconnect({ configPath: path })[0]?.text ?? connected;
    return { connected, disconnected };
  };

  it("keeps the options and variables the user added to Kepler's entry", () => {
    const { connected } = roundTrip(
      [
        "[mcp_servers.kepler]",
        'command = "old.exe"',
        "startup_timeout_sec = 60",
        "enabled_tools = [",
        '  "memory_search", # the one I use',
        "]",
        "enabled = false",
        "",
        "[mcp_servers.kepler.env]",
        'KEPLER_DATA_DIR = "C:\\old"',
        'MY_VAR = "1"',
        "",
      ].join("\n"),
    );
    expect(connected).toContain(
      'startup_timeout_sec = 60\nenabled_tools = [\n  "memory_search", # the one I use\n]\n',
    );
    expect(connected).toMatch(/\[mcp_servers\.kepler\.env\][^[]*MY_VAR = "1"/);
    expect(connected.match(/KEPLER_DATA_DIR/g)).toHaveLength(1);
    expect(connected).not.toContain("old");
    expect(connected).not.toContain("enabled = false"); // connecting turns it on
  });

  it("moves variables written inline or with dotted keys into the env table", () => {
    const { connected } = roundTrip(
      '[mcp_servers.kepler]\ncommand = "old"\nenv = { KEPLER_CLIENT = "codex", MY_VAR = "a, b" }\n',
    );
    expect(connected).toMatch(/\[mcp_servers\.kepler\.env\][^[]*MY_VAR = "a, b"/);
    expect(connected).not.toContain("env = {");
    const dotted = roundTrip('[mcp_servers.kepler]\ncommand = "old"\nenv.MY_VAR = "1"\n').connected;
    expect(dotted).toMatch(/\[mcp_servers\.kepler\.env\][^[]*\nMY_VAR = "1"/);
    expect(dotted).not.toContain("env.MY_VAR");
  });

  it("keeps a comment that belongs to the table after Kepler's", () => {
    const { connected, disconnected } = roundTrip(
      '[mcp_servers.kepler]\ncommand = "old"\n\n# my notes on a\n[projects.a]\ntrust_level = "trusted"\n',
    );
    const kept = '# my notes on a\n[projects.a]\ntrust_level = "trusted"\n';
    expect(connected.startsWith(kept)).toBe(true);
    expect(disconnected).toBe(kept);
  });

  it("does not take text inside a multi-line value for a table", () => {
    const text = [
      'notes = """',
      "[mcp_servers.kepler]",
      'say \\""" and go on',
      '"""',
      "other = '''",
      '[plugins."kepler@kepler"]',
      "enabled = true",
      "'''",
      "matrix = [",
      "  [1, 2], # ] not the end",
      "]",
      'model = "x"',
      "",
    ].join("\n");
    const { connected, disconnected } = roundTrip(text);
    expect(connected.startsWith(text)).toBe(true);
    expect(disconnected).toBe(text);
  });

  it("leaves a file alone when a multi-line value never ends", () => {
    const path = join(freshDataDir(), "config.toml");
    writeFileSync(path, 'notes = """\n[mcp_servers.kepler]\n');
    expect(() => planCodex(input(path))).toThrow(/not valid TOML/);
    expect(() => planCodexDisconnect({ configPath: path })).toThrow(/not valid TOML/);
  });

  it("keeps each line's own line end", () => {
    const text = "a = 1\nb = 2\r\nc = 3\n";
    const { connected, disconnected } = roundTrip(text);
    expect(connected.startsWith(text)).toBe(true);
    expect(disconnected).toBe(text);
  });

  it("reads the state: plugin only, both, or Kepler's own entry", () => {
    const home = freshDataDir();
    const env = { KEPLER_CODEX_HOME: home };
    const dataDir = freshDataDir();
    const path = join(home, "config.toml");
    expect(codexState(dataDir, env)).toBe("not_connected");
    writeFileSync(path, CONFIG);
    expect(codexState(dataDir, env)).toBe("out_of_date"); // through Claude Code's plugin only
    const keplerJs = join(dataDir, "kepler.js");
    writeFileSync(keplerJs, "");
    const [change] = planCodex({ ...input(path), keplerJs });
    writeFileSync(path, change?.text ?? "");
    expect(codexState(dataDir, env)).toBe("connected");
  });
});
it("keeps Codex call ids so tool results pair with their calls", () => {
  const call = codexEntryToClaude({
    type: "response_item",
    payload: {
      type: "function_call",
      name: "shell",
      call_id: "c9",
      arguments: '{"command":["bash","-lc","git commit -m x"]}',
    },
  });
  const out = codexEntryToClaude({
    type: "response_item",
    payload: { type: "function_call_output", call_id: "c9", output: "[main 1a2b3c4] x" },
  });
  expect(sessionCommits([call, out].filter((e) => e !== null))).toEqual([
    expect.objectContaining({ toolUseId: "c9", kind: "commit", ref: "1a2b3c4", title: "x" }),
  ]);
});

it("reads Codex's other command shapes, and skips a non-zero exit", () => {
  const call = (id: string, args: unknown) =>
    codexEntryToClaude({
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: id,
        arguments: JSON.stringify(args),
      },
    });
  const out = (id: string, output: string) =>
    codexEntryToClaude({
      type: "response_item",
      payload: { type: "function_call_output", call_id: id, output },
    });
  const entries = [
    call("a", { cmd: "gh pr create --fill" }),
    out(
      "a",
      JSON.stringify({
        output: "https://github.com/acme/app/pull/7\n",
        metadata: { exit_code: 0 },
      }),
    ),
    call("b", { command: ["git", "commit", "-m", "y"] }),
    out("b", "[main 2b3c4d5] y"),
    call("c", { command: ["bash", "-lc", "git commit -m z"] }),
    out("c", JSON.stringify({ output: "[main 3c4d5e6] z", metadata: { exit_code: 1 } })),
  ].filter((e) => e !== null);
  expect(sessionCommits(entries).map((c) => [c.kind, c.ref])).toEqual([
    ["pr", "7"],
    ["commit", "2b3c4d5"],
  ]);
});

describe("session title upgrades", () => {
  const header =
    "# Files mentioned by the user:\n\n## codex-clipboard-ada9ed83-c2c7-45e6-ae85-7288c08c9b31.png: /tmp/image.png\nImage attachment: true\n\n## My request:\n";
  const old = header.replace(/\s+/g, " ").slice(0, 80);
  function setup(request: string) {
    const store = freshStore();
    const dir = freshDataDir();
    const file = placeRollout(dir, ID);
    const original = readFileSync(file, "utf8");
    const capture = (text: string) => {
      writeFileSync(
        file,
        original.replace(
          '"Add a dark mode toggle to the settings page"',
          JSON.stringify(header + text),
        ),
      );
      captureSession(store, { sessionId: ID, client: "codex" }, { codexSessionsDir: dir });
    };
    capture(request);
    const title = () => listSessionRows(store, "user")[0]?.title;
    return { store, capture, title, db: store.db };
  }
  it("queues a repair on upgrade, recovers only exact matches and is idempotent", () => {
    const { store, db, title } = setup("Fix scrolling");
    expect(title()).toBe("Fix scrolling");
    db.exec(
      "drop view session_display; alter table session drop column title_origin; pragma user_version=31",
    );
    db.prepare("update session set title=?").run(old);
    migrate(db);
    expect(
      db
        .prepare("select count(*) from job where json_extract(payload,'$.titleOnly')=1")
        .pluck()
        .get(),
    ).toBe(1);
    expect(title()).toBe("Codex session");
    repairSessionTitle(store, ID);
    expect(title()).toBe("Fix scrolling");
    repairSessionTitle(store, ID);
    expect(title()).toBe("Fix scrolling");
    db.prepare("update session set title=?, title_origin=null").run(`${old}x`);
    repairSessionTitle(store, ID);
    expect(db.prepare("select title from session").pluck().get()).toBe(`${old}x`);
    db.prepare("update session set title=?, transcript_path=null").run(old);
    repairSessionTitle(store, ID);
    expect(title()).toBe("Codex session");
    expect(db.prepare("select title from session").pluck().get()).toBe(old);
  });
  it("improves a placeholder, rejects attachment titles and respects renames during summarization", () => {
    const { store, capture, title } = setup("");
    expect(title()).toBe("Codex session");
    capture("Explain layout shifts");
    expect(title()).toBe("Explain layout shifts");
    const summarize = (name: string) =>
      writeSessionSummary(store, "summarizer", {
        sessionId: ID,
        title: name,
        summary: "Investigated layout shifts.",
      });
    summarize(old);
    expect(title()).toBe("Explain layout shifts");
    summarize("Layout shift investigation");
    expect(title()).toBe("Layout shift investigation");
    updateSession(store, "user", { id: ID, title: "My investigation" });
    expect(summarize("New AI name").summary.title).toBe("My investigation");
    expect(title()).toBe("My investigation");
  });
});
