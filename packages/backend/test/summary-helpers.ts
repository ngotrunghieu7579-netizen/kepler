import { appendFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../src/db/open.js";
import { freshDataDir } from "./helpers.js";

export interface Setup {
  store: Store;
  dataDir: string;
}

export function setup(): Setup {
  const dataDir = freshDataDir();
  return { store: openStore({ dataDir }), dataDir };
}

export const entry = (
  role: "user" | "assistant",
  text: string,
  at = "2026-12-02T10:00:00.000Z",
  cwd = "C:\\Work\\demo",
) =>
  `${JSON.stringify({
    type: role,
    message: { role, content: text },
    timestamp: at,
    cwd,
    sessionId: "x",
  })}\n`;

export interface SeedOptions {
  id?: string;
  text?: string;
  ended?: boolean;
  summarizedBytes?: number;
  withTranscript?: boolean;
  projectId?: string;
  cwd?: string;
}

/** A finished session with a transcript copy in the data folder, as capture leaves it. */
export function seed(s: Setup, o: SeedOptions = {}): string {
  const id = o.id ?? "sess-1";
  const relative = join("transcripts", `${id}.jsonl`);
  let bytes = 0;
  if (o.withTranscript !== false) {
    mkdirSync(join(s.dataDir, "transcripts"), { recursive: true });
    const text =
      o.text ?? entry("user", "We plan the launch.") + entry("assistant", "Friday it is.");
    writeFileSync(join(s.dataDir, relative), text);
    bytes = Buffer.byteLength(text);
  }
  const t = "2026-12-02T10:00:00.000Z";
  s.store.db
    .prepare(
      `insert into session (id, client, project_id, cwd, title, started_at, ended_at, transcript_path,
         transcript_bytes, summarized_bytes, last_activity_at, archived, created_at, updated_at)
       values (?, 'claude-code', ?, ?, 'Claude Code in demo', ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(
      id,
      o.projectId ?? null,
      o.cwd ?? null,
      t,
      o.ended === false ? null : t,
      o.withTranscript === false ? null : relative,
      bytes,
      o.summarizedBytes ?? 0,
      t,
      t,
      t,
    );
  return id;
}

/** Adds lines to a seeded transcript and updates the row, as a later capture would. */
export function grow(s: Setup, id: string, text: string): void {
  const file = join(s.dataDir, "transcripts", `${id}.jsonl`);
  appendFileSync(file, text);
  s.store.db
    .prepare("update session set transcript_bytes = ? where id = ?")
    .run(statSync(file).size, id);
}

export const row = (s: Setup, id = "sess-1") =>
  s.store.db.prepare("select * from session where id = ?").get(id) as Record<string, unknown>;

export const memory = (title: string, more: object = {}) => ({
  title,
  body: `${title}, as the fake AI saw it.`,
  kind: "fact",
  topic: null,
  project_only: false,
  ...more,
});

export const answer = (
  summary = "Did a thing.\nDecided another.",
  memories = [memory("A fact")],
) => ({
  title: "Fake summary",
  summary,
  memories,
});

/** Saved memories that are not summaries, oldest first. */
export const facts = (s: Setup) =>
  s.store.db
    .prepare("select * from memory where kind != 'session_summary' order by rowid")
    .all() as Record<string, unknown>[];
