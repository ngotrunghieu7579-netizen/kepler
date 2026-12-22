import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { captureSession, syncDelegations } from "../src/capture/capture.js";
import { readDelegations } from "../src/capture/delegations.js";
import { withGists, withSummaryStates } from "../src/jobs/summary-state.js";
import { listSessionRows } from "../src/ops/sessions.js";
import { freshDataDir, freshStore } from "./helpers.js";

const root = "01b00000-0000-7000-8000-000000000001",
  child = "01b00000-0000-7000-8000-000000000002";
const rollout = readFileSync(
  join(import.meta.dirname, "fixtures", "transcripts", "codex-rollout.jsonl"),
  "utf8",
);
function fixture(driver = "claudeAgent") {
  const store = freshStore();
  const dir = freshDataDir(),
    file = join(dir, "statev2.sqlite");
  const source = new Database(file);
  source.exec(`
 create table orchestration_v2_projection_threads(thread_id,deleted_at,payload_json);
 create table orchestration_v2_projection_runs(run_id,thread_id,provider_thread_id,payload_json);
 create table orchestration_v2_projection_provider_threads(provider_thread_id,thread_id,driver,payload_json);
 create table orchestration_v2_projection_provider_turns(provider_thread_id,run_attempt_id,ordinal,payload_json);
 create table orchestration_v2_projection_subagents(thread_id,child_thread_id,run_id,origin,provider_thread_id,started_at,payload_json);
 insert into orchestration_v2_projection_threads values('parent',null,'{}'),('child',null,'{"lineage":{"relationshipToParent":"subagent","parentThreadId":"parent"}}');
 insert into orchestration_v2_projection_runs values('run','parent','p','{"modelSelection":{"model":"older"},"activeAttemptId":"a"}');
 insert into orchestration_v2_projection_provider_turns values('p','a',0,'{"model":"gpt-6.3-astra"}'),('p','next',1,'{"model":"later-model"}');
 insert into orchestration_v2_projection_subagents values('parent','child','run','app_owned','c','2026-12-20','{"model":"requested"}');
 `);
  const provider = source.prepare(
    "insert into orchestration_v2_projection_provider_threads values(?,?,?,?)",
  );
  const ref = (nativeId: string, driver: string) =>
    JSON.stringify({ nativeThreadRef: { nativeId, driver, strength: "strong" } });
  provider.run("p", "parent", "codex", ref(root, "codex"));
  provider.run("c", "child", driver, ref(child, driver));
  source
    .prepare("insert into orchestration_v2_projection_provider_turns values('c','b',0,?)")
    .run(JSON.stringify({ model: driver === "codex" ? "gpt-6.3-astra" : "claude-opus-5-5" }));
  source.close();
  const codexSessionsDir = join(dir, "sessions"),
    projectsDir = join(dir, "projects");
  const day = join(codexSessionsDir, "2026", "12", "01");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-date-${root}.jsonl`), rollout);
  mkdirSync(join(projectsDir, "slug"), { recursive: true });
  const claudeFile = join(projectsDir, "slug", `${child}.jsonl`);
  const log = (content: string) =>
    `${JSON.stringify({
      sessionId: child,
      type: "user",
      timestamp: "2026-12-01T10:00:00Z",
      message: { role: "user", content },
    })}\n`;
  if (driver === "claudeAgent") writeFileSync(claudeFile, log("Review"));
  const options = { codexSessionsDir, projectsDir, delegationDb: file };
  const rows = () =>
    withGists(store.db, withSummaryStates(store.db, listSessionRows(store, "user")));
  return { store, options, rows, dir, claudeFile, log };
}

it("links existing provider rows to the launching run, keeps provider labels, and allows later Claude captures", () => {
  const { store, options, rows, claudeFile, log } = fixture();
  const isolated = { ...options, delegationDb: join(freshDataDir(), "absent") };
  captureSession(store, { sessionId: root, client: "codex" }, isolated);
  captureSession(store, { sessionId: child }, isolated);
  expect(rows().some((r) => r.parentSessionId)).toBe(false);
  expect(syncDelegations(store, options)).toBe(0);
  expect(rows()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: root, client: "codex", model: "gpt-6.3-astra" }),
      expect.objectContaining({
        id: child,
        client: "claude-code",
        model: "claude-opus-5-5",
        parentSessionId: root,
        delegated: true,
      }),
    ]),
  );
  const before = store.db.prepare("select count(*) n from change_log").get();
  syncDelegations(store, options);
  expect(store.db.prepare("select count(*) n from change_log").get()).toEqual(before);
  const longer = log("Review") + log("Follow-up");
  writeFileSync(claudeFile, longer);
  captureSession(store, { sessionId: child }, options);
  expect(store.db.prepare("select transcript_bytes from session where id=?").get(child)).toEqual({
    transcript_bytes: Buffer.byteLength(longer),
  });
});

it("only imports exact delegated Codex archives, and handles a child arriving first", () => {
  const { store, options, rows, dir } = fixture("codex");
  const archive = join(dir, "archived_sessions");
  mkdirSync(archive);
  writeFileSync(join(archive, `rollout-date-${child}.jsonl`), rollout.replaceAll(root, child));
  writeFileSync(join(archive, "rollout-unrelated.jsonl"), rollout);
  expect(syncDelegations(store, options)).toBe(2);
  captureSession(store, { sessionId: child, client: "codex" }, options);
  captureSession(store, { sessionId: root, client: "codex" }, options);
  expect(rows()).toHaveLength(2);
  expect(rows().find((r) => r.id === child)?.parentSessionId).toBe(root);
  expect(
    store.db.prepare("select count(*) n from job where kind='summarize_session'").get(),
  ).toEqual({ n: 0 });
});

it("ignores an archive with the right filename but a different native ID", () => {
  const { store, options, dir, rows } = fixture("codex");
  const archive = join(dir, "archived_sessions");
  mkdirSync(archive);
  writeFileSync(join(archive, `rollout-date-${child}.jsonl`), rollout);
  captureSession(store, { sessionId: child, client: "codex" }, options);
  expect(rows()).toHaveLength(0);
});

it.each([
  "update orchestration_v2_projection_subagents set origin='provider_native'",
  "update orchestration_v2_projection_threads set deleted_at='now' where thread_id='child'",
  "update orchestration_v2_projection_threads set payload_json=replace(payload_json,'subagent','fork')",
  "update orchestration_v2_projection_provider_threads set payload_json=replace(payload_json,'strong','weak')",
  "drop table orchestration_v2_projection_runs",
])("ignores unverified links: %s", (sql) => {
  const { store, options } = fixture();
  const db = new Database(options.delegationDb);
  db.exec(sql);
  db.close();
  expect(readDelegations(store, options.delegationDb)).toEqual([]);
  expect(syncDelegations(store, options)).toBe(0);
});
