// The record_reference job (worker only): fills in, once, what a save could not record without the
// network or without reading a large file. A PR's recorded state comes from GitHub through
// pullStatus (the app's own policy and cache); a large local file is hashed by streaming it, and
// its modification time is kept with the hash, so reading its state later never needs the bytes.
// Nothing is ever overwritten: a second run, or a run after something else filled it, does nothing.
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import type { Store } from "../db/open.js";
import { writeTx } from "../db/open.js";
import type { JobHandler } from "../jobs/worker.js";
import { canonicalFile } from "../references/canonical.js";
import { pullStatus } from "./handoff-pulls.js";

const RETRY_MS = 15 * 60_000;
const GIVE_UP_MS = 24 * 60 * 60_000;

interface Row {
  id: string;
  kind: string;
  size: number | null;
  sha256: string | null;
  created_at: string;
  locator: string;
  recorded: string | null;
}

function payloadId(payload: unknown): string | null {
  const id = (payload as { attachmentId?: unknown } | null)?.attachmentId;
  return typeof id === "string" ? id : null;
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function recordPull(store: Store, a: Row): Promise<"done" | { waitUntil: Date }> {
  let recorded: { repo?: unknown; number?: unknown; state?: unknown };
  try {
    recorded = JSON.parse(a.recorded ?? "{}");
  } catch {
    return "done";
  }
  if (recorded.state !== undefined) return "done";
  if (typeof recorded.repo !== "string" || typeof recorded.number !== "string") return "done";
  const status = await pullStatus(store, { repo: recorded.repo, number: recorded.number });
  if (status.state === "off") return "done"; // GitHub is off for Memento: the state stays unchecked
  if (status.state === "limited" || status.state === "unknown") {
    const age = Date.now() - Date.parse(a.created_at);
    return age >= GIVE_UP_MS ? "done" : { waitUntil: new Date(Date.now() + RETRY_MS) };
  }
  if (!("title" in status)) return "done";
  const fill = {
    state: status.state,
    title: status.title,
    ...(status.head ? { head: status.head } : {}),
    checkedAt: new Date().toISOString(),
  };
  writeTx(store, () => {
    const current = store.db.prepare("select recorded from attachment where id = ?").get(a.id) as
      | { recorded: string | null }
      | undefined;
    if (!current) return;
    const now = JSON.parse(current.recorded ?? "{}");
    if (now.state !== undefined) return; // filled meanwhile: keep the first recording
    store.db
      .prepare("update attachment set recorded = ? where id = ?")
      .run(JSON.stringify({ ...now, ...fill }), a.id);
  });
  return "done";
}

/** The file's size and modification time, or null when it is gone or reached through a link. */
function statOf(path: string): { size: number; mtimeMs: number } | null {
  try {
    if (!canonicalFile(path)) return null;
    const { size, mtimeMs } = statSync(path);
    return { size, mtimeMs };
  } catch {
    return null;
  }
}

function recordedOf(a: Row): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(a.recorded ?? "{}");
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function recordFile(store: Store, a: Row): Promise<"done"> {
  if (a.sha256 !== null || a.size === null) return "done"; // hashed already, or never granted
  // Gone, or now reached through a junction or link (outside its grant): never hashed.
  const before = statOf(a.locator);
  if (!before) return "done";
  // Changed since it was recorded (another size, or another modification time when the save kept
  // one): that hash would be another file's.
  const recorded = recordedOf(a);
  if (before.size !== a.size) return "done";
  if (typeof recorded.mtimeMs === "number" && recorded.mtimeMs !== before.mtimeMs) return "done";
  const sha = await sha256Of(a.locator);
  const after = statOf(a.locator);
  if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return "done";
  writeTx(store, () => {
    store.db
      .prepare(
        "update attachment set sha256 = ?, recorded = ? where id = ? and sha256 is null and size = ?",
      )
      .run(sha, JSON.stringify({ ...recorded, mtimeMs: before.mtimeMs }), a.id, a.size);
  });
  return "done";
}

export const recordReferenceHandler: JobHandler = async (store, payload) => {
  const id = payloadId(payload);
  if (!id) return "done";
  const a = store.db
    .prepare(
      "select id, kind, size, sha256, created_at, locator, recorded from attachment where id = ?",
    )
    .get(id) as Row | undefined;
  if (!a) return "done";
  if (a.kind === "pr") return recordPull(store, a);
  if (a.kind === "local") return recordFile(store, a);
  return "done";
};
