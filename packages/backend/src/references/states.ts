// Every reference's state when the memory recorded it, and now (spec decision 11, the user's
// request: "when recorded" first, "now" beside it). Read-only and without the network: a PR's
// "now" comes from the shared cache, a commit's from local checkouts, a local file's only under
// the connection's grants. A URL has no "now": it is never fetched. Nothing here reads a file's
// bytes: a local file is compared by its size and the modification time the worker recorded with
// its hash (final review I2), so no large file ever blocks the MCP server or the app host.
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Db } from "../db/connection.js";
import type { LinkTargetType } from "../types.js";
import { canonicalFile, canonicalFolder } from "./canonical.js";
import { type CommitCheck, commitState } from "./commits.js";
import { cachedPull } from "./pull-cache.js";
import { goneTitle, targetOf } from "./targets.js";

export type RefState = "current" | "changed" | "missing" | "unavailable";

export interface ReferenceRef {
  toType: LinkTargetType;
  to: string;
  stamp: string | null;
  projectId: string | null;
}

export type ReferenceType =
  | "memory"
  | "document"
  | "session"
  | "skill"
  | "handoff"
  | "file"
  | "url"
  | "pr"
  | "commit";

export interface ReferenceState {
  type: ReferenceType;
  title: string;
  recorded: string;
  now: { state: RefState; text: string } | null;
}

type LocalAccess = (projectId: string | null, path: string) => boolean;

/** Bytes under 1 KB, then KB, MB or GB with one decimal (a whole number drops the ".0"). */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  const r = Math.round(n * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)} ${units[u]}`;
}

const short = (sha: string) => sha.slice(0, 7);
const now = (state: RefState, text: string) => ({ state, text });

function parse<T>(json: string | null): Partial<T> {
  try {
    const v: unknown = json ? JSON.parse(json) : {};
    return (v !== null && typeof v === "object" ? v : {}) as Partial<T>;
  } catch {
    return {};
  }
}

function maxVersion(db: Db, table: "memory_version" | "doc_version", id: string): number | null {
  const col = table === "memory_version" ? "memory_id" : "doc_id";
  const r = db.prepare(`select max(version) as v from ${table} where ${col} = ?`).get(id) as {
    v: number | null;
  };
  return r.v;
}

function versioned(db: Db, ref: ReferenceRef, type: "memory" | "document"): ReferenceState {
  const title = targetOf(db, ref.to)?.title ?? goneTitle(type);
  const recordedV = parse<{ version: number }>(ref.stamp).version;
  const recorded =
    typeof recordedV === "number"
      ? `Version ${recordedV}, when recorded`
      : "Recorded before stamps";
  const table = type === "memory" ? "memory_version" : "doc_version";
  const exists = db
    .prepare(
      type === "memory"
        ? "select 1 from memory where id = ?"
        : "select 1 from document where id = ?",
    )
    .get(ref.to);
  const v = exists ? maxVersion(db, table, ref.to) : null;
  if (v === null) return { type, title, recorded, now: now("missing", "Now deleted") };
  if (typeof recordedV !== "number")
    return { type, title, recorded, now: now("unavailable", `Now version ${v}`) };
  return {
    type,
    title,
    recorded,
    now: v === recordedV ? now("current", "Now the same") : now("changed", `Now version ${v}`),
  };
}

function skill(db: Db, ref: ReferenceRef): ReferenceState {
  const row = db
    .prepare("select name, content_hash, removed_at from skill where id = ?")
    .get(ref.to) as { name: string; content_hash: string; removed_at: string | null } | undefined;
  const hash = parse<{ contentHash: string }>(ref.stamp).contentHash;
  const recorded = hash ? `Skill text ${short(hash)}, when recorded` : "Recorded before stamps";
  const title = row?.name ?? goneTitle("skill");
  if (!row || row.removed_at)
    return { type: "skill", title, recorded, now: now("missing", "Now removed") };
  if (!hash) return { type: "skill", title, recorded, now: now("unavailable", "Now present") };
  return {
    type: "skill",
    title,
    recorded,
    now: row.content_hash === hash ? now("current", "Now the same") : now("changed", "Now changed"),
  };
}

function handoff(db: Db, ref: ReferenceRef): ReferenceState {
  const row = db.prepare("select title, revision from handoff where id = ?").get(ref.to) as
    | { title: string; revision: number }
    | undefined;
  const rev = parse<{ revision: number }>(ref.stamp).revision;
  const recorded =
    typeof rev === "number" ? `Revision ${rev}, when recorded` : "Recorded before stamps";
  const title = row?.title ?? goneTitle("handoff");
  if (!row) return { type: "handoff", title, recorded, now: now("missing", "Now deleted") };
  if (typeof rev !== "number")
    return {
      type: "handoff",
      title,
      recorded,
      now: now("unavailable", `Now revision ${row.revision}`),
    };
  return {
    type: "handoff",
    title,
    recorded,
    now:
      row.revision === rev
        ? now("current", "Now the same")
        : now("changed", `Now revision ${row.revision}`),
  };
}

function session(db: Db, ref: ReferenceRef): ReferenceState {
  const row = db
    .prepare("select display_title as title from session_display where id = ?")
    .get(ref.to) as { title: string } | undefined;
  return {
    type: "session",
    title: row?.title ?? "",
    recorded: "Session",
    now: row ? now("current", "Now the same") : now("missing", "Now deleted"),
  };
}

interface AttachmentRow {
  id: string;
  kind: string;
  filename: string;
  size: number | null;
  sha256: string | null;
  locator: string;
  recorded: string | null;
}

function projectFolders(db: Db, projectId: string | null): string[] {
  if (!projectId) return [];
  return (
    db
      .prepare("select path from project_path where project_id = ? order by created_at, key")
      .all(projectId) as {
      path: string;
    }[]
  ).map((r) => r.path);
}

/** A commit's state now in these checkouts, in words. */
function commitNow(sha: string, checkouts: string[]): { state: RefState; text: string } {
  const state = commitState(sha, checkouts);
  const text =
    state === "current"
      ? "In the checkout"
      : state === "missing"
        ? "Not in the checkout"
        : "No checkout to check";
  return now(state, text);
}

type SessionCommit = { kind: "commit" | "pr"; ref: string; repo: string | null };

/** A session's commit is looked up only in its own folder, under the grant of its project. */
function sessionCheckouts(
  c: SessionCommit,
  projectId: string | null,
  access: LocalAccess,
): string[] {
  return c.repo && isAbsolute(c.repo) && access(projectId, c.repo) ? [c.repo] : [];
}

/** The lookup sessionCommitNow makes for a commit, for checkCommits to ask about ahead. */
export function sessionCommitCheck(
  c: SessionCommit,
  projectId: string | null,
  access: LocalAccess,
): CommitCheck | null {
  return c.kind === "commit"
    ? { sha: c.ref, checkouts: sessionCheckouts(c, projectId, access) }
    : null;
}

/**
 * The state now of a commit or PR a session made (Task 28). Nothing was recorded to compare with,
 * so a PR reads as it is now. A commit is looked up only in its own folder, under the grant of
 * the session's project (as a cited commit is under the memory's).
 */
export function sessionCommitNow(
  dataDir: string,
  c: SessionCommit,
  projectId: string | null,
  access: LocalAccess,
): { state: RefState; text: string } {
  if (c.kind === "commit") return commitNow(c.ref, sessionCheckouts(c, projectId, access));
  const cached = c.repo ? cachedPull(dataDir, c.repo, c.ref) : null;
  if (!cached) return now("unavailable", "Not checked yet");
  return now("current", pullNow(cached));
}

/** A PR's state now, in words: "Now merged", or "Now open, head abc1234". */
function pullNow(cached: { state: string; head?: string }): string {
  return cached.state === "merged"
    ? "Now merged"
    : `Now ${cached.state}${cached.head ? `, head ${short(cached.head)}` : ""}`;
}

/**
 * A cited commit is looked up in the memory's project folders and the folder it was recorded in,
 * each under the grant.
 */
function commitLookup(
  db: Db,
  a: Pick<AttachmentRow, "locator" | "recorded">,
  ref: ReferenceRef,
  access: LocalAccess,
): CommitCheck {
  const r = parse<{ sha: string; repo: string | null }>(a.recorded);
  const folders = projectFolders(db, ref.projectId);
  if (typeof r.repo === "string" && isAbsolute(r.repo) && !folders.includes(r.repo))
    folders.push(r.repo);
  return {
    sha: r.sha ?? a.locator,
    checkouts: folders.filter((dir) => access(ref.projectId, dir)),
  };
}

/** The lookup referenceState makes for a cited commit, for checkCommits to ask about ahead. */
export function referenceCommitCheck(
  db: Db,
  ref: ReferenceRef,
  access: LocalAccess,
): CommitCheck | null {
  if (ref.toType !== "attachment") return null;
  const a = db
    .prepare("select locator, recorded from attachment where id = ? and kind = 'commit'")
    .get(ref.to) as Pick<AttachmentRow, "locator" | "recorded"> | undefined;
  return a ? commitLookup(db, a, ref, access) : null;
}

function attachment(
  db: Db,
  dataDir: string,
  ref: ReferenceRef,
  access: LocalAccess,
): ReferenceState {
  const a = db
    .prepare(
      "select id, kind, filename, size, sha256, locator, recorded from attachment where id = ?",
    )
    .get(ref.to) as AttachmentRow | undefined;
  if (!a)
    return {
      type: "file",
      title: "",
      recorded: "Recorded before stamps",
      now: now("missing", "Now deleted"),
    };
  switch (a.kind) {
    case "url":
      return { type: "url", title: a.filename, recorded: a.locator, now: null };
    case "pr": {
      const r = parse<{ repo: string; number: string; state: string; head: string }>(a.recorded);
      const n = r.number ?? "";
      const recorded = r.state
        ? `PR #${n}, ${r.state}${r.head ? `, head ${short(r.head)}` : ""}, when recorded`
        : `PR #${n}, state not yet checked`;
      const cached = r.repo && r.number ? cachedPull(dataDir, r.repo, r.number) : null;
      if (!cached)
        return {
          type: "pr",
          title: a.filename,
          recorded,
          now: now("unavailable", "Not checked yet"),
        };
      // Recorded before its state was known: nothing to compare with, so it reads as it is now.
      if (!r.state)
        return { type: "pr", title: a.filename, recorded, now: now("current", pullNow(cached)) };
      const same = cached.state === r.state && (cached.head ?? null) === (r.head ?? null);
      return {
        type: "pr",
        title: a.filename,
        recorded,
        now: same ? now("current", "Now the same") : now("changed", pullNow(cached)),
      };
    }
    case "commit": {
      const { sha, checkouts } = commitLookup(db, a, ref, access);
      return {
        type: "commit",
        title: a.filename,
        recorded: `Commit ${short(sha)}, when recorded`,
        now: commitNow(sha, checkouts),
      };
    }
    case "managed": {
      const recorded =
        a.size === null
          ? `${a.filename}, when recorded`
          : `${a.filename}, ${formatSize(a.size)}, when recorded`;
      const root = join(dataDir, "attachments");
      const stored = existsSync(join(root, a.id)) && !existsSync(join(root, `${a.id}.purged`));
      return {
        type: "file",
        title: a.filename,
        recorded,
        now: stored ? now("current", "Stored in Memento") : now("missing", "Removed from Memento"),
      };
    }
    default: {
      const parts = [a.filename];
      if (a.size !== null) parts.push(formatSize(a.size));
      if (a.sha256) parts.push(`sha ${short(a.sha256)}`);
      const recorded = `${parts.join(", ")}, when recorded`;
      const ungranted: ReferenceState = {
        type: "file",
        title: a.filename,
        recorded,
        now: now("unavailable", "Not checked: no access granted"),
      };
      // A grant covers the path as written: through a junction or link, it is outside it, and
      // nothing is told about it (not even whether it is there).
      if (!access(ref.projectId, a.locator) || !canonicalFolder(a.locator)) return ungranted;
      let stat: { size: number; mtimeMs: number };
      try {
        if (!canonicalFile(a.locator)) return ungranted;
        stat = statSync(a.locator);
      } catch {
        return { type: "file", title: a.filename, recorded, now: now("missing", "Now missing") };
      }
      // Recorded without a grant: nothing to compare with, so it can only be present.
      if (a.size === null && a.sha256 === null) {
        return {
          type: "file",
          title: a.filename,
          recorded,
          now: now("unavailable", "Now present"),
        };
      }
      const file = (state: RefState, text: string): ReferenceState => ({
        type: "file",
        title: a.filename,
        recorded,
        now: now(state, text),
      });
      if (a.size !== null && stat.size !== a.size) return file("changed", "Now changed");
      // Never hashed here: a touched file (same size, another modification time) may hold other
      // bytes. The worker hashes; a row recorded before it kept the time compares by size alone.
      const mtimeMs = parse<{ mtimeMs: number }>(a.recorded).mtimeMs;
      if (typeof mtimeMs === "number" && stat.mtimeMs !== mtimeMs)
        return file("changed", "Modified since recorded");
      return file("current", "Now the same");
    }
  }
}

/** The recorded and current state of one reference. Never throws for a missing target. */
export function referenceState(
  db: Db,
  dataDir: string,
  ref: ReferenceRef,
  localAccess: LocalAccess,
): ReferenceState {
  switch (ref.toType) {
    case "memory":
    case "document":
      return versioned(db, ref, ref.toType);
    case "skill":
      return skill(db, ref);
    case "handoff":
      return handoff(db, ref);
    case "session":
      return session(db, ref);
    default:
      return attachment(db, dataDir, ref, localAccess);
  }
}
