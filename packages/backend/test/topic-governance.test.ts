// Topic governance (issue #28): every agent and the summarizer go through one back-end rule. A
// save reuses an existing topic by name, old name or clear meaning, or leaves the memory loose in
// the asteroid belt; it never creates a topic. Creating a topic is the user's call.
//
// The embedder here places texts at chosen angles, so these tests check the decision logic,
// not the calibrated thresholds (those are measured by scripts/topic-routing.ts).
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { readConfig } from "../src/config.js";
import { checkConflicts } from "../src/contradictions/handler.js";
import { SCHEMA_VERSION } from "../src/db/migrate.js";
import { openStore, type Store } from "../src/db/open.js";
import { topicRows } from "../src/db/topics.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import {
  forgetMemory,
  restoreMemory,
  type SaveResult,
  saveMemory,
  updateMemory,
} from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { reviewConflict, reviewCounts, reviewPage } from "../src/ops/reviews.js";
import { searchMemory } from "../src/ops/search.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { editTopic, listTopics } from "../src/ops/topics.js";
import { setTopicSettings, topicSettings } from "../src/ops-app-only/topic-settings.js";
import type { Caller } from "../src/types.js";
import { askedPairs, verdicts } from "./ai-replies.js";
import { KEPLER_JS } from "./cli.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { dropProvenance, freshDataDir, freshStore, saved } from "./helpers.js";

// Subjects a text can carry as #tags. Each text also gets an axis of its own, so two texts on
// one subject are similar (0.64) without being near-duplicates (0.88).
const SUBJECTS = ["auth", "ui", "db", "garden"];
const own = new Map<string, number>();
async function angledEmbedder(_dir: string, texts: string[]): Promise<Float32Array[]> {
  return texts.map((t) => {
    const v = new Float32Array(384);
    const tags = SUBJECTS.filter((s) => t.includes(`#${s}`));
    for (const s of tags) v[SUBJECTS.indexOf(s)] = 0.8 / Math.sqrt(tags.length);
    if (!own.has(t)) own.set(t, 10 + own.size);
    v[own.get(t) as number] = 0.6;
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  });
}

beforeEach(() => setEmbedderForTests(angledEmbedder));
afterEach(() => setEmbedderForTests(null));

let n = 0;
async function save(
  store: Store,
  caller: Caller,
  body: string,
  extra: { topic?: string; project?: string } = {},
) {
  n++;
  return (await saveMemory(store, caller, { title: `Memory ${n}`, body, ...extra })) as Extract<
    SaveResult,
    { status: "saved" }
  >;
}

/** A topic the user made, with `size` embedded members on one subject. */
async function userTopic(store: Store, name: string, tag: string, size = 3, project?: string) {
  const ids: string[] = [];
  for (let i = 0; i < size; i++)
    ids.push(saved(await save(store, "user", `Fact ${i} about #${tag}`, { project })).id);
  const { topicId } = editTopic(store, "user", { action: "new", name, ids, project });
  await drain({ store, handlers: embedHandlers });
  return topicId as string;
}

const topicCount = (store: Store) =>
  (store.db.prepare("select count(*) as n from topic").get() as { n: number }).n;
const memberOf = (store: Store, id: string) =>
  (
    store.db.prepare("select topic_id as t from topic_member where memory_id=?").get(id) as
      | { t: string }
      | undefined
  )?.t ?? null;
const allowAgents = (store: Store) =>
  writeFileSync(
    join(store.dataDir, "config.json"),
    JSON.stringify({ topics: { agentsMayCreate: true } }),
  );

describe("saving never creates a topic for an agent", () => {
  it("files synonymous hints from different agents under the one existing topic", async () => {
    const store = freshStore();
    createProject(store, "user", { name: "App" });
    const auth = await userTopic(store, "Authentication", "auth", 3, "App");
    const results = [
      await save(store, "codex", "Login opens the browser #auth", {
        topic: "Login",
        project: "App",
      }),
      await save(store, "claude-code", "Tokens rotate #auth", { topic: "Auth", project: "App" }),
      await save(store, "claude-desktop", "Sign-out clears tokens #auth", { project: "App" }),
      await save(store, "cursor", "Keychain stores it #auth", {
        topic: "Sign in",
        project: "App",
      }),
    ];
    for (const r of results) {
      expect(r.topic).toMatchObject({ status: "assigned", topicId: auth, by: "meaning" });
      expect(memberOf(store, r.memory.id)).toBe(auth);
    }
    expect(topicCount(store)).toBe(1);
  });

  it("leaves an unrelated memory loose, searchable and listed, whatever name it suggests", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    const r = await save(store, "codex", "Tomatoes need staking #garden", { topic: "Garden" });
    expect(r.topic).toMatchObject({ status: "unassigned", reason: "no_match" });
    expect(topicCount(store)).toBe(1);
    expect(memberOf(store, r.memory.id)).toBeNull();
    expect(listTopics(store, "codex", {}).memories.find((m) => m.id === r.memory.id)).toEqual({
      id: r.memory.id,
      title: r.memory.title,
      topicId: null,
      also: [],
    });
    const hits = await searchMemory(store, "codex", { query: "Tomatoes staking" });
    expect(hits.map((h) => h.id)).toContain(r.memory.id);
  });

  it("leaves a memory that fits two topics about equally in the belt", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    await userTopic(store, "Interface", "ui");
    const r = await save(store, "codex", "Login button colour #auth #ui", { topic: "Login UI" });
    expect(r.topic).toMatchObject({ status: "unassigned", reason: "ambiguous" });
    expect(memberOf(store, r.memory.id)).toBeNull();
    expect(topicCount(store)).toBe(2);
  });

  it("doesn't judge by meaning a topic with fewer than three embedded members", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth", 2);
    const r = await save(store, "codex", "Another login fact #auth");
    expect(r.topic).toMatchObject({ status: "unassigned", reason: "too_few_members" });
  });

  it("reuses a topic by its name in any case or spacing, and by its old names", async () => {
    const store = freshStore();
    const id = await userTopic(store, "Front-end", "ui");
    for (const hint of ["front-end", "FRONT END", "frontend"]) {
      const r = await save(store, "codex", "Unrelated words", { topic: hint });
      expect(r.topic).toMatchObject({ status: "assigned", topicId: id, by: "name" });
    }
    editTopic(store, "user", { action: "rename", id, name: "Interface" });
    const old = await save(store, "codex", "More unrelated words", { topic: "Front end" });
    expect(old.topic).toMatchObject({ status: "assigned", topicId: id, by: "alias" });
    const other = await userTopic(store, "Styling", "ui");
    editTopic(store, "user", { action: "merge", id: other, destination: id });
    const merged = await save(store, "claude-code", "Still unrelated", { topic: "styling" });
    expect(merged.topic).toMatchObject({ status: "assigned", topicId: id, by: "alias" });
    expect(listTopics(store, "user", {}).topics[0]?.aliases).toEqual(["Front-end", "Styling"]);
  });

  it("matches only by name when the search model isn't there, still saves, and looks again once embedded", async () => {
    const store = freshStore();
    const id = await userTopic(store, "Authentication", "auth");
    setEmbedderForTests(null);
    const named = await save(store, "codex", "Login #auth", { topic: "authentication" });
    expect(named.topic).toMatchObject({ status: "assigned", topicId: id, by: "name" });
    const synonym = await save(store, "codex", "Login again #auth", { topic: "Login" });
    expect(synonym.topic).toMatchObject({ status: "unassigned", reason: "pending" });
    const loose = await save(store, "codex", "No hint #auth");
    expect(loose.topic).toMatchObject({ status: "unassigned", reason: "pending" });
    const elsewhere = createProject(store, "user", { name: "Empty" }).id;
    const empty = await save(store, "codex", "x", { topic: "Anything", project: elsewhere });
    expect(empty.topic).toMatchObject({ status: "unassigned", reason: "pending" });
    expect(topicCount(store)).toBe(1);
    const total = store.db.prepare("select count(*) as n from memory").get() as { n: number };
    expect(total.n).toBe(7);
    // The model arrives: each loose memory gets its one look, and only clear fits are filed.
    setEmbedderForTests(angledEmbedder);
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, synonym.memory.id)).toBe(id);
    expect(memberOf(store, loose.memory.id)).toBe(id);
    expect(memberOf(store, empty.memory.id)).toBeNull();
    const pending = store.db.prepare("select count(*) as n from topic_pending").get() as {
      n: number;
    };
    expect(pending.n).toBe(0);
  });

  it("never files across projects or between a project and general memory", async () => {
    const store = freshStore();
    const a = createProject(store, "user", { name: "A" }).id;
    const b = createProject(store, "user", { name: "B" }).id;
    await userTopic(store, "Auth", "auth", 3, a);
    await userTopic(store, "Interface", "ui", 3, b);
    const inB = await save(store, "codex", "Login #auth", { topic: "Auth", project: b });
    expect(inB.topic).toMatchObject({ status: "unassigned", reason: "no_match" });
    const general = await save(store, "codex", "Login #auth", { topic: "Auth" });
    expect(general.topic).toMatchObject({ status: "unassigned", reason: "no_topics" });
    expect(listTopics(store, "user", { project: b }).topics.map((t) => t.name)).toEqual([
      "Interface",
    ]);
  });

  it("lets the user name a new topic when saving, as before", async () => {
    const store = freshStore();
    const r = await save(store, "user", "Anything", { topic: "Recipes" });
    expect(r.topic).toMatchObject({ status: "assigned", name: "Recipes", by: "created" });
    const agent = await save(store, "codex", "Anything else", { topic: "Cooking" });
    expect(agent.topic).toMatchObject({ status: "unassigned" });
    expect(topicCount(store)).toBe(1);
  });
});

describe("the summarizer follows the same rule", () => {
  it("files by meaning in the session's project and creates nothing", async () => {
    const store = freshStore();
    const project = createProject(store, "user", { name: "App" }).id;
    const auth = await userTopic(store, "Authentication", "auth", 3, project);
    const { session } = saveSessionSummary(store, "claude-code", {
      title: "Login work",
      summary: "Worked on login.",
      project,
    });
    const save = (input: Parameters<typeof saveMemory>[2]) =>
      saveMemory(store, "summarizer", input, { boundSessionId: session.id });
    // A decision without a project goes to the session's project, and so do its topics.
    const decision = (await save({
      title: "Use PKCE",
      body: "Decided on PKCE for login #auth",
      kind: "decision",
      topic: "Security",
    })) as Extract<SaveResult, { status: "saved" }>;
    expect(decision.memory.projectId).toBe(project);
    expect(decision.topic).toMatchObject({ status: "assigned", topicId: auth, by: "meaning" });
    const loose = (await save({
      title: "Likes tea",
      body: "The user drinks green tea #garden",
      topic: "Drinks",
    })) as Extract<SaveResult, { status: "saved" }>;
    expect(loose.topic).toMatchObject({ status: "unassigned" });
    expect(topicCount(store)).toBe(1);
  });
});

describe("concurrent saves", () => {
  it("from two connections never create a topic and save every memory exactly once", async () => {
    const dataDir = freshDataDir();
    const one = openStore({ dataDir });
    const two = openStore({ dataDir });
    try {
      const auth = await userTopic(one, "Authentication", "auth");
      const hints = ["Login", "Auth", "Sign in", "Identity", undefined];
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          save(i % 2 ? one : two, i % 2 ? "codex" : "claude-code", `Concurrent ${i} #auth`, {
            topic: hints[i % hints.length],
          }),
        ),
      );
      expect(results.every((r) => r.status === "saved")).toBe(true);
      expect(new Set(results.map((r) => r.memory.id)).size).toBe(20);
      expect(topicCount(two)).toBe(1);
      for (const r of results) expect(memberOf(two, r.memory.id)).toBe(auth);
      const rows = two.db
        .prepare("select count(*) as n from memory where body like 'Concurrent %'")
        .get() as { n: number };
      expect(rows.n).toBe(20);
    } finally {
      one.close();
      two.close();
    }
  });
});

describe("topic_edit can't be used to get around the rule", () => {
  it("refuses an agent's new topic unless the user has allowed it", async () => {
    const store = freshStore();
    const id = saved(await save(store, "codex", "Loose #garden")).id;
    expect(() => editTopic(store, "codex", { action: "new", name: "Garden", ids: [id] })).toThrow(
      /Only the user names topics/,
    );
    expect(topicCount(store)).toBe(0);
    editTopic(store, "user", { action: "new", name: "Garden", ids: [id] });
    expect(topicCount(store)).toBe(1);
  });

  it("with permission, still refuses empty topics, second names and loose memories that fit a topic", async () => {
    const store = freshStore();
    allowAgents(store);
    const auth = await userTopic(store, "Authentication", "auth");
    editTopic(store, "user", { action: "rename", id: auth, name: "Identity" });
    const fits: string[] = [];
    for (let i = 0; i < 3; i++) fits.push(saved(await save(store, "user", `Login ${i} #auth`)).id);
    const garden: string[] = [];
    for (let i = 0; i < 3; i++)
      garden.push(saved(await save(store, "user", `Beds ${i} #garden`)).id);
    await drain({ store, handlers: embedHandlers });
    // The user's saves were filed by meaning; put the login ones back in the belt.
    editTopic(store, "user", { action: "move", ids: fits, destination: null });
    expect(() => editTopic(store, "codex", { action: "new", name: "Garden" })).toThrow(/ids/);
    expect(() =>
      editTopic(store, "codex", { action: "new", name: "authentication", ids: garden }),
    ).toThrow(/old name/);
    expect(() => editTopic(store, "codex", { action: "new", name: "Login", ids: fits })).toThrow(
      /matches the existing topic "Identity"/,
    );
    // One clear fit among unrelated memories is enough to refuse.
    expect(() =>
      editTopic(store, "codex", {
        action: "new",
        name: "Mixed",
        ids: [...garden, fits[0] as string],
      }),
    ).toThrow(/matches the existing topic "Identity"/);
    expect(topicCount(store)).toBe(1);
    const { topicId } = editTopic(store, "codex", {
      action: "new",
      name: "Garden",
      ids: garden,
      id: null,
    });
    expect(memberOf(store, garden[0] as string)).toBe(topicId);
    expect(() =>
      editTopic(store, "claude-code", { action: "rename", id: topicId, name: "Authentication" }),
    ).toThrow(/old name/);
    // A split from an existing topic is a deliberate change, not judged by meaning.
    const members = listTopics(store, "user", {})
      .memories.filter((m) => m.topicId === auth)
      .map((m) => m.id);
    expect(
      editTopic(store, "codex", { action: "new", name: "Tokens", ids: members.slice(0, 1) })
        .topicId,
    ).toBeTruthy();
  });

  it("lets the user take an old name for a new topic, and undo restores old names", async () => {
    const store = freshStore();
    const auth = await userTopic(store, "Authentication", "auth");
    const rename = editTopic(store, "user", { action: "rename", id: auth, name: "Identity" });
    expect(listTopics(store, "user", {}).topics[0]?.aliases).toEqual(["Authentication"]);
    editTopic(store, "user", { action: "undo", undoId: rename.undoId ?? "" });
    expect(listTopics(store, "user", {}).topics[0]).toMatchObject({
      name: "Authentication",
      aliases: [],
    });
    const again = editTopic(store, "user", { action: "rename", id: auth, name: "Identity" });
    const fresh = editTopic(store, "user", { action: "new", name: "authentication" });
    const after = listTopics(store, "user", {}).topics;
    expect(after.find((t) => t.id === auth)?.aliases).toEqual([]);
    expect(after.find((t) => t.id === fresh.topicId)?.name).toBe("authentication");
    editTopic(store, "user", { action: "undo", undoId: fresh.undoId ?? "" });
    expect(listTopics(store, "user", {}).topics.find((t) => t.id === auth)?.aliases).toEqual([
      "Authentication",
    ]);
    expect(again.undoId).toBeTruthy();
  });

  it("keeps archived and restored memories in their topic, never filing them twice", async () => {
    const store = freshStore();
    const auth = await userTopic(store, "Authentication", "auth");
    const r = await save(store, "codex", "Login #auth");
    expect(memberOf(store, r.memory.id)).toBe(auth);
    forgetMemory(store, "user", { id: r.memory.id });
    restoreMemory(store, "user", { id: r.memory.id });
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, r.memory.id)).toBe(auth);
    const count = store.db
      .prepare("select count(*) as n from topic_member where memory_id=?")
      .get(r.memory.id) as { n: number };
    expect(count.n).toBe(1);
  });

  it("refuses an agent's rename without permission, so a topic can't be repurposed as a twin", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    const garden = await userTopic(store, "Garden", "garden");
    expect(() =>
      editTopic(store, "codex", { action: "rename", id: garden, name: "Login" }),
    ).toThrow(/Only the user names topics/);
    expect(listTopics(store, "user", {}).topics.map((t) => t.name)).toEqual([
      "Authentication",
      "Garden",
    ]);
  });

  it("refuses moving memories into a topic and then splitting them off as a new one", async () => {
    const store = freshStore();
    allowAgents(store);
    await userTopic(store, "Authentication", "auth");
    const garden = await userTopic(store, "Garden", "garden");
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push(saved(await save(store, "user", `Login ${i} #auth`)).id);
    await drain({ store, handlers: embedHandlers });
    editTopic(store, "codex", { action: "move", ids, destination: garden });
    expect(() => editTopic(store, "codex", { action: "new", name: "Login", ids })).toThrow(
      /matches the existing topic "Authentication"/,
    );
  });

  it("turns the permission on and off only through the app's setting", async () => {
    const store = freshStore();
    const id = saved(await save(store, "user", "Beds #garden")).id;
    expect(topicSettings(store)).toEqual({ agentsMayCreate: false });
    setTopicSettings(store, { agentsMayCreate: true });
    expect(
      editTopic(store, "codex", { action: "new", name: "Garden", ids: [id] }).topicId,
    ).toBeTruthy();
    setTopicSettings(store, { agentsMayCreate: false });
    expect(readConfig(store.dataDir).topics.agentsMayCreate).toBe(false);
  });
});

describe("through the real MCP server", () => {
  it("two agents' processes saving at once follow the same rule, and can't create topics", async () => {
    const dataDir = freshDataDir();
    const store = openStore({ dataDir });
    setEmbedderForTests(null); // the servers have no search model either: names only
    const first = saved(await save(store, "user", "Seed"));
    const auth = editTopic(store, "user", {
      action: "new",
      name: "Authentication",
      ids: [first.id],
    }).topicId;
    store.close();
    const connect = async (agent: string) => {
      const client = new Client({ name: "qa-client", version: "1" });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [KEPLER_JS, "mcp"],
          env: {
            ...(process.env as Record<string, string>),
            KEPLER_DATA_DIR: dataDir,
            KEPLER_CLIENT: agent,
          },
        }),
      );
      return client;
    };
    const clients = await Promise.all([connect("codex"), connect("claude-code")]);
    try {
      const call = async (client: Client, name: string, args: Record<string, unknown>) => {
        const r = await client.callTool({ name, arguments: args });
        const text = (r.content as { text?: string }[]).map((c) => c.text ?? "").join("");
        return { isError: r.isError === true, text };
      };
      const hints = ["authentication", "Login", "AUTHENTICATION", "Auth"];
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          call(clients[i % 2] as Client, "memory_save", {
            title: `Parallel ${i}`,
            body: `Parallel save number ${i}`,
            topic: hints[i % hints.length],
          }),
        ),
      );
      for (const [i, r] of results.entries()) {
        expect(r.isError, r.text).toBe(false);
        const topic = JSON.parse(r.text).topic;
        if (i % 2 === 0) expect(topic).toMatchObject({ status: "assigned", topicId: auth });
        else expect(topic).toMatchObject({ status: "unassigned", reason: "pending" });
      }
      const denied = await call(clients[0] as Client, "topic_edit", {
        action: "new",
        name: "Login",
        ids: [first.id],
      });
      expect(denied.isError).toBe(true);
      expect(denied.text).toMatch(/Only the user names topics/);
    } finally {
      await Promise.all(clients.map((c) => c.close()));
    }
    const check = openStore({ dataDir });
    try {
      expect(topicCount(check)).toBe(1);
      const saves = check.db
        .prepare(
          "select count(*) as n, count(distinct source) as agents from memory where title like 'Parallel %'",
        )
        .get() as { n: number; agents: number };
      expect(saves).toEqual({ n: 12, agents: 2 });
    } finally {
      check.close();
    }
  }, 60_000);
});

describe("edge cases the review asked about", () => {
  /** An app save: the host never loads the search model. */
  const appSave = async (store: Store, body: string, project?: string) =>
    saved(
      await saveMemory(
        store,
        "user",
        { title: `App ${++n}`, body, project },
        { vectorCheck: false },
      ),
    );

  it("files the app's own saves once they are embedded, unless the user placed them first", async () => {
    const store = freshStore();
    const auth = await userTopic(store, "Authentication", "auth");
    const later = await appSave(store, "Written in the app #auth");
    const placed = await appSave(store, "Also in the app #auth");
    editTopic(store, "user", { action: "move", ids: [placed.id], destination: null });
    const other = createProject(store, "user", { name: "Other" }).id;
    const moved = await appSave(store, "Moved away #auth");
    updateMemory(store, "user", { id: moved.id, project: other });
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, later.id)).toBe(auth);
    expect(memberOf(store, placed.id)).toBeNull();
    expect(memberOf(store, moved.id)).toBeNull();
  });

  it("keeps the memory when placement fails", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    store.db.exec("drop table topic_alias"); // any error inside placement
    const r = await save(store, "codex", "Still saved #auth", { topic: "Login" });
    expect(r.status).toBe("saved");
    expect(r.topic).toMatchObject({ status: "unassigned", reason: "failed" });
    const row = store.db
      .prepare("select count(*) as n from memory where id=?")
      .get(r.memory.id) as {
      n: number;
    };
    expect(row.n).toBe(1);
  });

  it("files a forced save by meaning too", async () => {
    const store = freshStore();
    const auth = await userTopic(store, "Authentication", "auth");
    const r = (await saveMemory(store, "codex", {
      title: "Forced",
      body: "Forced past the duplicate check #auth",
      force: true,
    })) as Extract<SaveResult, { status: "saved" }>;
    expect(r.topic).toMatchObject({ status: "assigned", topicId: auth, by: "meaning" });
  });

  it("leaves archived members out of the evidence", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    const first = listTopics(store, "user", {}).memories[0]?.id as string;
    forgetMemory(store, "user", { id: first });
    const r = await save(store, "codex", "Another login fact #auth");
    expect(r.topic).toMatchObject({ status: "unassigned", reason: "too_few_members" });
  });

  it("doesn't treat names that differ by more than separators as one", async () => {
    const store = freshStore();
    const release = await userTopic(store, "Release 1.2", "db");
    const r = await save(store, "codex", "Unrelated words", { topic: "Release 12" });
    expect(r.topic).not.toMatchObject({ topicId: release, by: "name" });
    await userTopic(store, "Front-end", "ui");
    await userTopic(store, "Frontend", "garden");
    const both = await save(store, "codex", "More unrelated words", { topic: "front end" });
    expect(both.topic).not.toMatchObject({ by: "name" });
  });

  it("accepts an undo token issued before the aliases existed", async () => {
    const store = freshStore();
    const auth = await userTopic(store, "Authentication", "auth");
    const { undoId } = editTopic(store, "user", { action: "rename", id: auth, name: "Identity" });
    // Rewrite the token as a pre-0010 build stored it: no aliases in its snapshot or hash, and
    // the rename's alias gone, as if the rename had happened before the upgrade.
    store.db.exec("delete from topic_alias");
    const state = (snapshot: { topics: Record<string, unknown>[]; members: unknown[] }) => ({
      topics: snapshot.topics.map(({ aliases: _drop, ...t }) => t),
      members: snapshot.members,
    });
    const row = store.db.prepare("select snapshot from topic_undo where id=?").get(undoId) as {
      snapshot: string;
    };
    const after = state(topicRows(store.db, null) as never);
    store.db
      .prepare("update topic_undo set snapshot=?, after_hash=? where id=?")
      .run(
        JSON.stringify(state(JSON.parse(row.snapshot))),
        createHash("sha256").update(JSON.stringify(after)).digest("hex"),
        undoId,
      );
    editTopic(store, "user", { action: "undo", undoId: undoId ?? "" });
    expect(listTopics(store, "user", {}).topics[0]).toMatchObject({
      name: "Authentication",
      aliases: [],
    });
  });

  it("migrates a version 9 database with topics to the current schema and keeps them", async () => {
    const dataDir = freshDataDir();
    let store = openStore({ dataDir });
    const before = await (async () => {
      await userTopic(store, "Authentication", "auth");
      return listTopics(store, "user", {});
    })();
    store.db.exec(
      "drop trigger topic_pending_moved; drop table topic_pending; drop table topic_alias;",
    );
    dropProvenance(store.db);
    store.db.pragma("user_version = 9");
    store.close();
    store = openStore({ dataDir });
    try {
      expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(listTopics(store, "user", {})).toEqual(before);
      const r = await save(store, "codex", "After the upgrade #auth");
      expect(r.topic).toMatchObject({ status: "assigned", by: "meaning" });
    } finally {
      store.close();
    }
  });
});

// Integration checks for topic governance and conflict review running together.
describe("topic placement and local conflict review", () => {
  it("checks deferred desktop placements against another topic and the belt without inventing topics", async () => {
    const store = freshStore();
    const project = createProject(store, "user", { name: "Combined" }).id;
    const auth = await userTopic(store, "Authentication", "auth", 3, project);
    const storage = await userTopic(store, "Storage", "db", 3, project);
    editTopic(store, "user", { action: "rename", project, id: storage, name: "Persistence" });
    setUpkeep(store, true);
    const first = await save(store, "codex", "Login requires a PIN #auth", {
      topic: "Storage",
      project,
    });
    expect(first.topic).toMatchObject({ status: "assigned", by: "alias", topicId: storage });
    const deferred = await saveMemory(
      store,
      "user",
      {
        title: "Local sign in",
        body: "Login never requires a PIN #auth",
        project,
        kind: "decision",
      },
      { vectorCheck: false },
    );
    expect(deferred).toMatchObject({ status: "saved", topic: { reason: "pending" } });
    const second = saved(deferred);
    const belt = await save(store, "codex", "Another sign in option #auth #db", {
      project,
      topic: "Unknown",
    });
    expect(memberOf(store, belt.memory.id)).toBeNull();
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, second.id)).toBe(auth);
    expect(memberOf(store, first.memory.id)).toBe(storage);
    expect(topicCount(store)).toBe(2);
    expect(store.db.prepare("select count(*) from topic_pending").pluck().get()).toBe(0);
    const fake = fakeAsk((input) => {
      const texts = new Map(
        [...input.prompt.matchAll(/<memory ref="(m\d+)"[^>]*>\n([\s\S]*?)\n<\/memory>/g)].map(
          (m) => [m[1], m[2] as string],
        ),
      );
      return ok({
        pairs: askedPairs(input.prompt).map(([a, b]) => {
          const both = `${texts.get(a)} ${texts.get(b)}`;
          const clash = both.includes("never requires") && both.includes("Login requires");
          const verdict = clash ? "conflict" : "fine";
          return { a, b, verdict, newer: null, point: clash ? "PIN or not." : null };
        }),
      });
    });
    await drain({ store, handlers: { check_conflicts: checkConflicts(fake.ask) } });
    // Loose and filed memories are all compared with each other.
    const judged = store.db
      .prepare("select count(*) from conflict_judged where (a=? and b=?) or (a=? and b=?)")
      .pluck();
    for (const other of [belt.memory.id, first.memory.id])
      expect(judged.get(second.id, other, other, second.id)).toBe(1);
    expect(reviewCounts(store).total).toBe(1);
    const row = reviewPage(store, { offset: 0 })?.row;
    if (!row) throw Error("Expected cross-topic review");
    reviewConflict(store, "user", {
      id: row.id,
      expected: "possible",
      action: "context",
      reason: "Two environments",
    });
    expect(memberOf(store, first.memory.id)).toBe(storage);
    expect(memberOf(store, second.id)).toBe(auth);
    expect(memberOf(store, belt.memory.id)).toBeNull();
  });
  it("leaves detection working when deferred topic placement fails", async () => {
    const store = freshStore();
    await userTopic(store, "Authentication", "auth");
    setUpkeep(store, true);
    const candidate = saved(
      await saveMemory(
        store,
        "user",
        { title: "Sign in", body: "Sign in #auth" },
        { vectorCheck: false },
      ),
    );
    store.db.exec(
      "create trigger failed_filing before insert on topic_member begin select raise(abort,'simulated placement error'); end;",
    );
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, candidate.id)).toBeNull();
    expect(
      store.db
        .prepare(
          "select count(*) from job where kind='check_conflicts' and status='queued' and json_extract(payload,'$.memoryId')=?",
        )
        .pluck()
        .get(candidate.id),
    ).toBe(1);
    const fine = fakeAsk(verdicts("fine"));
    await checkConflicts(fine.ask)(store, { memoryId: candidate.id });
    expect(fine.calls).toHaveLength(1);
    expect(
      store.db
        .prepare("select count(*) from conflict_judged where a=? or b=?")
        .pluck()
        .get(candidate.id, candidate.id),
    ).toBe(3);
    // A later edit must not silently retry a failed assignment.
    store.db.exec("drop trigger failed_filing");
    updateMemory(store, "user", { id: candidate.id, body: "Updated sign in #auth" });
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, candidate.id)).toBeNull();
    expect(store.db.prepare("select count(*) from topic_pending").pluck().get()).toBe(0);
  });
  it("keeps pending placement and the new scope consistent across a project move", async () => {
    const store = freshStore();
    const original = createProject(store, "user", { name: "Old" }).id;
    const current = createProject(store, "user", { name: "New" }).id;
    await userTopic(store, "Authentication", "auth", 3, original);
    await userTopic(store, "Other auth", "auth", 3, current);
    setUpkeep(store, true);
    const pending = saved(
      await saveMemory(
        store,
        "user",
        { title: "Move before embedding", body: "Requires login #auth", project: original },
        { vectorCheck: false },
      ),
    );
    updateMemory(store, "user", { id: pending.id, project: current });
    await drain({ store, handlers: embedHandlers });
    expect(memberOf(store, pending.id)).toBeNull();
    store.db.exec(`delete from job where kind='check_conflicts'`);
    await checkConflicts(fakeAsk(verdicts("conflict")).ask)(store, { memoryId: pending.id });
    // The three of its new project, and the very close ones elsewhere, each naming its side.
    const total = reviewCounts(store).total;
    const projects: (string | null)[] = [];
    for (let offset = 0; offset < total; offset++) {
      const review = reviewPage(store, { offset });
      const sides = [review?.first.memory, review?.second.memory];
      expect(sides.map((m) => m?.id)).toContain(pending.id);
      projects.push(sides.find((m) => m?.id !== pending.id)?.projectId ?? null);
    }
    expect(projects.filter((p) => p === current)).toHaveLength(3);
  });
});
