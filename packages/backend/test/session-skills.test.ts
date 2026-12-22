import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { captureSession, scanStoredSession } from "../src/capture/capture.js";
import { migrate } from "../src/db/migrate.js";
import type { Store } from "../src/db/open.js";
import { pinSkill, sessionSkills } from "../src/db/session-skills.js";
import { withGists, withSummaryStates } from "../src/jobs/summary-state.js";
import { createMcpServer } from "../src/mcp/server.js";
import { saveMemory } from "../src/ops/memory.js";
import { listSessionRows } from "../src/ops/sessions.js";
import { syncSkills } from "../src/skills/sync.js";
import { scanEntries } from "../src/transcripts/read.js";
import { skillCalls } from "../src/transcripts/skills.js";
import { freshStore } from "./helpers.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/transcripts/skill-call.jsonl", import.meta.url));
const SKILL_FILE =
  "---\nname: probe-skill\ndescription: A neutral probe skill for the Kepler spike.\n---\n# Probe skill\n\nReply with the word done.\n";

async function withProbeSkill(store: Store, file = SKILL_FILE) {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  mkdirSync(join(root, "probe-skill"));
  writeFileSync(join(root, "probe-skill", "SKILL.md"), file);
  await syncSkills(store, {
    sources: [
      {
        id: "claude-code",
        agent: "claude-code",
        scope: "user",
        root,
        layout: "plain",
        namespace: "",
      },
    ],
  });
}
const calls = () => skillCalls(scanEntries(readFileSync(FIXTURE)).entries);

function projectsWithFixture(sessionId: string): { projects: string; slug: string } {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  const slug = join(projects, "slug");
  mkdirSync(slug);
  copyFileSync(FIXTURE, join(slug, `${sessionId}.jsonl`));
  return { projects, slug };
}

describe("session skills", () => {
  it("finds the Skill call and the text it loaded", () => {
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({ name: "probe-skill" });
    expect(calls()[0]?.text).toContain("Reply with the word done.");
  });

  it("removes the base directory line, and keeps text that has none", () => {
    expect(calls()[0]?.text?.startsWith("# Probe skill")).toBe(true);
    const entries = scanEntries(readFileSync(FIXTURE)).entries.map((e) => {
      if (e.isMeta !== true) return e;
      return {
        ...e,
        message: {
          role: "user",
          content: [{ type: "text", text: "# Probe skill\n\nReply with the word done.\n" }],
        },
      };
    });
    expect(skillCalls(entries)[0]?.text).toBe("# Probe skill\n\nReply with the word done.\n");
  });

  it("a call with no linked text has text null; text is never taken by position", () => {
    const entries = scanEntries(readFileSync(FIXTURE)).entries.map((e) =>
      e.isMeta === true ? { ...e, sourceToolUseID: "toolu_other" } : e,
    );
    expect(skillCalls(entries)[0]?.text).toBeNull();
  });

  it("pins the version whose text matches exactly", async () => {
    const store = freshStore();
    await withProbeSkill(store);
    expect(pinSkill(store.db, "probe-skill", calls()[0]?.text ?? null)).toMatchObject({
      version: 1,
      contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it("records an unknown version when the text differs by one character", async () => {
    const store = freshStore();
    await withProbeSkill(store, SKILL_FILE.replace("done.", "done!"));
    const pinned = pinSkill(store.db, "probe-skill", calls()[0]?.text ?? null);
    expect(pinned.skillId).not.toBeNull();
    expect(pinned).toMatchObject({ version: null, contentHash: null });
  });

  it("an unknown skill or a missing text pins nothing it cannot prove", async () => {
    const store = freshStore();
    await withProbeSkill(store);
    expect(pinSkill(store.db, "other:probe-skill", "x")).toEqual({
      skillId: null,
      version: null,
      contentHash: null,
    });
    expect(pinSkill(store.db, "probe-skill", null)).toMatchObject({
      version: null,
      contentHash: null,
    });
  });

  it("capture writes the session's skills", async () => {
    const store = freshStore();
    await withProbeSkill(store);
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    captureSession(store, { sessionId }, { projectsDir: projects });
    const timeline = withGists(
      store.db,
      withSummaryStates(store.db, listSessionRows(store, "user")),
    );
    const output = timeline.find((row) => row.id === sessionId);
    expect(output?.skills).toEqual([{ name: "probe-skill", skillId: expect.any(String) }]);
    expect(sessionSkills(store.db, sessionId)).toEqual([
      expect.objectContaining({ name: "probe-skill", version: 1 }),
    ]);
    captureSession(store, { sessionId }, { projectsDir: projects });
    expect(sessionSkills(store.db, sessionId)).toHaveLength(1);
  });

  it("an older session gets its skills from Kepler's own copy, after Claude's file is gone", async () => {
    const store = freshStore();
    await withProbeSkill(store);
    const sessionId = "21111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    captureSession(store, { sessionId }, { projectsDir: projects });
    store.db.prepare("delete from session_skill").run();
    store.db
      .prepare("update session set source_path = ? where id = ?")
      .run(join(projects, "gone.jsonl"), sessionId);
    scanStoredSession(store, sessionId);
    expect(sessionSkills(store.db, sessionId)).toEqual([
      expect.objectContaining({ name: "probe-skill", version: 1 }),
    ]);
  });

  it("the migration queues one scan per captured Claude Code session, once", async () => {
    const store = freshStore();
    const sessionId = "31111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    captureSession(store, { sessionId }, { projectsDir: projects });
    store.db.exec("drop trigger session_skill_change_insert; drop table session_skill;");
    store.db.pragma("user_version = 16");
    migrate(store.db);
    store.db.pragma("user_version = 16");
    migrate(store.db);
    const jobs = store.db
      .prepare("select payload, priority from job where kind = 'scan_session'")
      .all();
    expect(jobs).toEqual([{ payload: JSON.stringify({ sessionId }), priority: 2 }]);
  });
});

describe("automatic session corrected at capture (B1)", () => {
  async function connect(store: Store, env: Record<string, string>, resolve: () => string | null) {
    const server = createMcpServer({ store, env, sessionResolver: { name: "t", resolve } });
    const [c, sv] = InMemoryTransport.createLinkedPair();
    await server.connect(sv);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(c);
    return async (title: string, toolUseId: string) => {
      const r = (await client.callTool({
        name: "memory_save",
        arguments: { title, body: "b" },
        _meta: { "claudecode/toolUseId": toolUseId },
      })) as { content: { text: string }[] };
      return JSON.parse(r.content[0]?.text ?? "null").memory.id as string;
    };
  }
  const versionOf = (store: Store, id: string) =>
    store.db
      .prepare(
        "select session_id as sessionId, attribution, tool_use_id as toolUseId from memory_version where memory_id = ?",
      )
      .get(id);
  /** A transcript holding one assistant tool call with this id. */
  function transcriptWithCall(slug: string, sessionId: string, toolUseId: string) {
    const line = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;
    writeFileSync(
      join(slug, `${sessionId}.jsonl`),
      line({
        type: "user",
        sessionId,
        timestamp: "2026-12-16T12:00:00.000Z",
        message: { role: "user", content: "save it" },
      }) +
        line({
          type: "assistant",
          sessionId,
          timestamp: "2026-12-16T12:00:01.000Z",
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id: toolUseId, name: "mcp__kepler__memory_save", input: {} },
            ],
          },
        }),
    );
  }

  it("clears a stale guess once the call turns up in another session's transcript", async () => {
    const store = freshStore();
    const old = "81111111-2222-3333-4444-555555555555";
    const real = "82222222-2222-3333-4444-555555555555";
    const { projects, slug } = projectsWithFixture(old);
    captureSession(store, { sessionId: old }, { projectsDir: projects });
    const save = await connect(store, {}, () => old); // a stale record still names the old session
    const id = await save("Wrongly stamped", "toolu_real_call");
    expect(versionOf(store, id)).toEqual({
      sessionId: old,
      attribution: "automatic",
      toolUseId: "toolu_real_call",
    });
    transcriptWithCall(slug, real, "toolu_real_call");
    captureSession(store, { sessionId: real }, { projectsDir: projects });
    expect(versionOf(store, id)).toMatchObject({ sessionId: null, attribution: null });
    const log = readFileSync(join(store.dataDir, "logs", "sessions.log"), "utf8");
    expect(log).toContain(old);
    expect(log).toContain(real);
  });

  it("keeps a right guess, a fork that copied the call, and a call found nowhere", async () => {
    const store = freshStore();
    const s = "83333333-2222-3333-4444-555555555555";
    const fork = "84444444-2222-3333-4444-555555555555";
    const projects = mkdtempSync(join(tmpdir(), "projects-"));
    const slug = join(projects, "slug");
    mkdirSync(slug);
    const save = await connect(store, {}, () => s);
    const right = await save("Right", "toolu_right");
    const nowhere = await save("Nowhere", "toolu_nowhere");
    transcriptWithCall(slug, s, "toolu_right");
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    transcriptWithCall(slug, fork, "toolu_right");
    captureSession(store, { sessionId: fork }, { projectsDir: projects });
    expect(versionOf(store, right)).toMatchObject({ sessionId: s, attribution: "automatic" });
    expect(versionOf(store, nowhere)).toMatchObject({ sessionId: s, attribution: "automatic" });
  });

  it("counts calls made by the session's subagents, and keeps the proof after their files go", async () => {
    const store = freshStore();
    const s = "85555555-2222-3333-4444-555555555555";
    const other = "86666666-2222-3333-4444-555555555555";
    const { projects, slug } = projectsWithFixture(s);
    const sub = join(slug, s, "subagents");
    mkdirSync(sub, { recursive: true });
    writeFileSync(
      join(sub, "agent-a1.jsonl"),
      `${JSON.stringify({ type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_from_subagent", name: "mcp__kepler__memory_save", input: {} }] } })}\n`,
    );
    const save = await connect(store, {}, () => s);
    const id = await save("From a subagent", "toolu_from_subagent");
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    rmSync(sub, { recursive: true });
    transcriptWithCall(slug, other, "toolu_from_subagent"); // impossible in practice; the proof wins
    captureSession(store, { sessionId: other }, { projectsDir: projects });
    expect(versionOf(store, id)).toMatchObject({ sessionId: s, attribution: "automatic" });
  });

  it("a summarizer write carries no tool call, so a continued session never loses it", async () => {
    const store = freshStore();
    const s = "87777777-2222-3333-4444-555555555555";
    const { projects, slug } = projectsWithFixture(s);
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    const input = { title: "From the summary", body: "b" };
    const result = await saveMemory(store, "summarizer", input, { boundSessionId: s });
    if (result.status !== "saved") throw new Error("not saved");
    const id = result.memory.id;
    expect(versionOf(store, id)).toEqual({
      sessionId: s,
      attribution: "automatic",
      toolUseId: null,
    });
    transcriptWithCall(slug, "88888888-2222-3333-4444-555555555555", "toolu_summarizer_call");
    captureSession(
      store,
      { sessionId: "88888888-2222-3333-4444-555555555555" },
      { projectsDir: projects },
    );
    const more = readFileSync(FIXTURE, "utf8");
    writeFileSync(join(slug, `${s}.jsonl`), more + more);
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    expect(versionOf(store, id)).toMatchObject({ sessionId: s, attribution: "automatic" });
  });
  it("a fork captured first never clears a call its source made after Kepler's last copy", async () => {
    const store = freshStore();
    const s = "91111111-2222-3333-4444-555555555555";
    const fork = "92222222-2222-3333-4444-555555555555";
    const projects = mkdtempSync(join(tmpdir(), "projects-"));
    const slug = join(projects, "slug");
    mkdirSync(slug);
    const line = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;
    const user = (id: string) =>
      line({
        type: "user",
        sessionId: id,
        timestamp: "2026-12-16T12:00:00.000Z",
        message: { role: "user", content: "go" },
      });
    const call = (id: string, toolUseId: string) =>
      line({
        type: "assistant",
        sessionId: id,
        timestamp: "2026-12-16T12:00:01.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: toolUseId, name: "mcp__kepler__memory_save", input: {} },
          ],
        },
      });
    writeFileSync(join(slug, `${s}.jsonl`), user(s));
    captureSession(store, { sessionId: s }, { projectsDir: projects }); // a sweep, mid-session
    const save = await connect(store, {}, () => s);
    const id = await save("Right", "toolu_X");
    appendFileSync(join(slug, `${s}.jsonl`), call(s, "toolu_X"));
    writeFileSync(join(slug, `${fork}.jsonl`), user(fork) + call(fork, "toolu_X") + user(fork));
    captureSession(store, { sessionId: fork }, { projectsDir: projects });
    expect(versionOf(store, id)).toMatchObject({ sessionId: s, attribution: "automatic" });
  });

  it("a subagent's call stays proven when its files go and the session goes on", async () => {
    const store = freshStore();
    const s = "94444444-2222-3333-4444-555555555555";
    const { projects, slug } = projectsWithFixture(s);
    const sub = join(slug, s, "subagents");
    mkdirSync(sub, { recursive: true });
    writeFileSync(
      join(sub, "agent-a1.jsonl"),
      `${JSON.stringify({ type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_sub", name: "mcp__kepler__memory_save", input: {} }] } })}\n`,
    );
    const save = await connect(store, {}, () => s);
    const id = await save("From a subagent", "toolu_sub");
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    rmSync(sub, { recursive: true });
    appendFileSync(join(slug, `${s}.jsonl`), readFileSync(FIXTURE, "utf8"));
    captureSession(store, { sessionId: s }, { projectsDir: projects });
    expect(versionOf(store, id)).toMatchObject({ sessionId: s, attribution: "automatic" });
  });

  it("a summary saved for a new session does not carry the caller's tool call", async () => {
    const store = freshStore();
    const server = createMcpServer({
      store,
      env: {},
      sessionResolver: { name: "t", resolve: () => null },
    });
    const [c, sv] = InMemoryTransport.createLinkedPair();
    await server.connect(sv);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(c);
    const r = (await client.callTool({
      name: "session_save_summary",
      arguments: { title: "T", summary: "S" },
      _meta: { "claudecode/toolUseId": "toolu_sum" },
    })) as { content: { text: string }[] };
    const summaryId = JSON.parse(r.content[0]?.text ?? "null").summary.id as string;
    expect(
      store.db
        .prepare("select tool_use_id from memory_version where memory_id = ?")
        .pluck()
        .get(summaryId),
    ).toBeNull();
  });
});
