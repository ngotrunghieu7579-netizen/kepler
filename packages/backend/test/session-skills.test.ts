import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { captureSession, scanStoredSession } from "../src/capture/capture.js";
import { migrate } from "../src/db/migrate.js";
import type { Store } from "../src/db/open.js";
import { pinSkill, sessionSkills } from "../src/db/session-skills.js";
import { saveMemory } from "../src/ops/memory.js";
import { syncSkills } from "../src/skills/sync.js";
import { scanEntries } from "../src/transcripts/read.js";
import { skillCalls } from "../src/transcripts/skills.js";
import { freshStore } from "./helpers.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/transcripts/skill-call.jsonl", import.meta.url));
const SKILL_FILE =
  "---\nname: probe-skill\ndescription: A neutral probe skill for the Kepler spike.\n---\n# Probe skill\n\nReply with the word done.\n";
const SKILL_CALL_ID = "toolu_01PsZc5GryxCxvGhNxsUhTRZ";
const BEFORE_LAST_ENTRY = "2026-12-16T12:08:00.000Z";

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

describe("automatic session confirmed at capture", () => {
  async function versionWithCall(
    store: Store,
    sessionId: string,
    toolUseId: string,
    createdAt = BEFORE_LAST_ENTRY,
  ) {
    const saved = await saveMemory(
      store,
      "user",
      { title: `Note ${toolUseId}`, body: "b" },
      { vectorCheck: false },
    );
    if (!("memory" in saved)) throw new Error("not saved");
    store.db
      .prepare(
        "update memory_version set session_id = ?, attribution = 'automatic', tool_use_id = ?, created_at = ? where memory_id = ?",
      )
      .run(sessionId, toolUseId, createdAt, saved.memory.id);
    return saved.memory.id;
  }
  const versionOf = (store: Store, id: string) =>
    store.db
      .prepare(
        "select session_id as sessionId, attribution from memory_version where memory_id = ?",
      )
      .get(id);

  it("keeps a version whose call is in the transcript and clears one whose call is not", async () => {
    const store = freshStore();
    const sessionId = "41111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    const kept = await versionWithCall(store, sessionId, SKILL_CALL_ID);
    const wrong = await versionWithCall(store, sessionId, "toolu_not_in_this_session");
    captureSession(store, { sessionId }, { projectsDir: projects });
    expect(versionOf(store, kept)).toEqual({ sessionId, attribution: "automatic" });
    expect(versionOf(store, wrong)).toEqual({ sessionId: null, attribution: null });
    const log = readFileSync(join(store.dataDir, "logs", "sessions.log"), "utf8");
    expect(log).toContain(sessionId);
    expect(log).toContain("toolu_not_in_this_session");
  });

  it("counts calls made by the session's subagents", async () => {
    const store = freshStore();
    const sessionId = "51111111-2222-3333-4444-555555555555";
    const { projects, slug } = projectsWithFixture(sessionId);
    mkdirSync(join(slug, sessionId, "subagents"), { recursive: true });
    writeFileSync(
      join(slug, sessionId, "subagents", "agent-a1.jsonl"),
      `${JSON.stringify({ type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_from_subagent", name: "mcp__kepler__memory_save", input: {} }] } })}\n`,
    );
    const id = await versionWithCall(store, sessionId, "toolu_from_subagent");
    captureSession(store, { sessionId }, { projectsDir: projects });
    expect(versionOf(store, id)).toEqual({ sessionId, attribution: "automatic" });
  });

  it("does not judge a version written after the transcript's last entry", async () => {
    const store = freshStore();
    const sessionId = "61111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    const id = await versionWithCall(
      store,
      sessionId,
      "toolu_not_written_yet",
      "2026-12-16T13:00:00.000Z",
    );
    captureSession(store, { sessionId }, { projectsDir: projects });
    expect(versionOf(store, id)).toEqual({ sessionId, attribution: "automatic" });
  });

  it("leaves explicit attributions and versions with no call id alone", async () => {
    const store = freshStore();
    const sessionId = "71111111-2222-3333-4444-555555555555";
    const { projects } = projectsWithFixture(sessionId);
    const explicit = await versionWithCall(store, sessionId, "toolu_explicit");
    store.db
      .prepare("update memory_version set attribution = 'explicit' where memory_id = ?")
      .run(explicit);
    const noCall = await versionWithCall(store, sessionId, "toolu_x");
    store.db
      .prepare("update memory_version set tool_use_id = null where memory_id = ?")
      .run(noCall);
    captureSession(store, { sessionId }, { projectsDir: projects });
    expect(versionOf(store, explicit)).toEqual({ sessionId, attribution: "explicit" });
    expect(versionOf(store, noCall)).toEqual({ sessionId, attribution: "automatic" });
  });
});
