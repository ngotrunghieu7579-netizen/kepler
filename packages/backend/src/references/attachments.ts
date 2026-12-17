// Memory attachments (enhanced memory, spec decisions 10 and 18): small files are copied into
// Kepler as managed attachments, large files stay where they are as local references, and URLs, PRs
// and commits are recorded by locator. Sync, no network: a PR's state comes from the shared cache
// and is filled later by the record_reference job when the cache has none.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { Db } from "../db/connection.js";
import { KeplerError } from "../errors.js";
import { isLocalGrantPath } from "../handoffs/access.js";
import { storage } from "../handoffs/attachments.js";
import { canonicalFile, canonicalFolder } from "./canonical.js";
import { cachedPull, parsePullRef } from "./pull-cache.js";

/** Spec decision 10 says "about 20 MB"; the builder fixed it at 20 MiB. */
export const MANAGED_MAX_BYTES = 20 * 1024 * 1024;

export type AttachmentKind = "managed" | "local" | "url" | "pr" | "commit";

export interface AttachmentRow {
  id: string;
  kind: AttachmentKind;
  filename: string;
  mime: string;
  size: number | null;
  sha256: string | null;
  created_at: string;
  locator: string;
  recorded: string | null;
}

export interface PreparedAttachment {
  row: AttachmentRow;
  /** Removes a managed copy when the write is rolled back or the save turns out a duplicate. */
  discard(): void;
}

/** Locator-only references (url, pr, commit) carry this type: the row's mime may not be null. */
const LINK_MIME = "text/uri-list";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
};
const mimeOf = (path: string) => MIME[extname(path).toLowerCase()] ?? "application/octet-stream";

const nothing = () => {};
const invalid = (message: string): never => {
  throw new KeplerError("invalid", message);
};

function row(fields: Omit<AttachmentRow, "id" | "created_at">, id = randomUUID()): AttachmentRow {
  return { id, created_at: new Date().toISOString(), ...fields };
}

/** A small granted file, read and hashed but not yet copied into Kepler (storeFile copies it). */
export interface FileToStore {
  filename: string;
  mime: string;
  bytes: Buffer;
  sha256: string;
}

/**
 * A local file, without copying anything. Without a grant for its path the file is never opened
 * or stat'ed: it is recorded by its path alone. With one it must be a plain file (not a link or a
 * hard-linked name); above MANAGED_MAX_BYTES it is kept where it is, with its size and
 * modification time (`recorded`, as {mtimeMs}), and hashed later by the worker; up to that it is
 * read and hashed, for storeFile to copy into Kepler. A grant covers the path as written: a path
 * through a junction or link is treated as ungranted, before anything about it is looked at.
 */
export function inspectFile(path: string, granted: boolean): PreparedAttachment | FileToStore {
  if (!isLocalGrantPath(path)) invalid("Pass an absolute local path to a file.");
  const abs = resolve(path);
  const filename = basename(abs).slice(0, 255);
  const mime = mimeOf(abs);
  const byPathOnly = (): PreparedAttachment => ({
    row: row({
      kind: "local",
      filename,
      mime,
      size: null,
      sha256: null,
      locator: abs,
      recorded: null,
    }),
    discard: nothing,
  });
  if (!granted || !canonicalFolder(abs)) return byPathOnly();
  const stat = lstatSync(abs);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    invalid("Pass a regular file, not a folder or a link.");
  if (!canonicalFile(abs)) return byPathOnly();
  if (stat.size > MANAGED_MAX_BYTES)
    return {
      row: row({
        kind: "local",
        filename,
        mime,
        size: stat.size,
        sha256: null,
        locator: abs,
        recorded: JSON.stringify({ mtimeMs: stat.mtimeMs }),
      }),
      discard: nothing,
    };
  const bytes = readFileSync(abs);
  return { filename, mime, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Copies a small file into Kepler as a managed attachment. */
export function storeFile(dataDir: string, f: FileToStore): PreparedAttachment {
  const id = randomUUID();
  const root = storage(dataDir);
  const target = join(root, id);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, f.bytes, { flag: "wx" });
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return {
    row: row(
      {
        kind: "managed",
        filename: f.filename,
        mime: f.mime,
        size: f.bytes.length,
        sha256: f.sha256,
        locator: id,
        recorded: null,
      },
      id,
    ),
    discard: () => rmSync(target, { force: true }),
  };
}

/** A local file, copied into Kepler when it is small and granted (inspectFile, then storeFile). */
export function prepareFile(dataDir: string, path: string, granted: boolean): PreparedAttachment {
  const f = inspectFile(path, granted);
  return "bytes" in f ? storeFile(dataDir, f) : f;
}

/** A web page, by its URL (http or https only). It is never fetched. */
export function prepareUrl(url: string): PreparedAttachment {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return invalid("Pass an http or https URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    invalid("Pass an http or https URL.");
  return {
    row: row({
      kind: "url",
      filename: `${parsed.host}${parsed.pathname}`.slice(0, 255),
      mime: LINK_MIME,
      size: null,
      sha256: null,
      locator: parsed.href,
      recorded: null,
    }),
    discard: nothing,
  };
}

/** A GitHub pull request, with its state from the shared cache when the cache has one. */
export function preparePull(dataDir: string, ref: string): PreparedAttachment {
  const pull = parsePullRef(ref.trim());
  if (!pull) return invalid("Pass a GitHub pull request URL or owner/repo#number.");
  const cached = cachedPull(dataDir, pull.repo, pull.number);
  const recorded = {
    repo: pull.repo,
    number: pull.number,
    ...(cached ? { state: cached.state, title: cached.title } : {}),
    ...(cached?.head ? { head: cached.head } : {}),
    at: new Date().toISOString(),
  };
  return {
    row: row({
      kind: "pr",
      filename: `PR #${pull.number}`,
      mime: LINK_MIME,
      size: null,
      sha256: null,
      locator: pull.href,
      recorded: JSON.stringify(recorded),
    }),
    discard: nothing,
  };
}

/** A commit, by its sha (7 to 40 hex characters) or its GitHub commit URL. */
export function prepareCommit(ref: string, repoDir: string | null): PreparedAttachment {
  const trimmed = ref.trim();
  const url = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/commit\/([0-9a-f]{7,40})\/?$/i.exec(
    trimmed,
  );
  const sha = (url ? url[2] : /^[0-9a-f]{7,40}$/i.test(trimmed) ? trimmed : null)?.toLowerCase();
  if (!sha) return invalid("Pass a commit sha (7 to 40 hex characters) or a GitHub commit URL.");
  return {
    row: row({
      kind: "commit",
      filename: `Commit ${sha.slice(0, 7)}`,
      mime: LINK_MIME,
      size: null,
      sha256: null,
      locator: sha,
      recorded: JSON.stringify({ sha, repo: url ? url[1] : repoDir, at: new Date().toISOString() }),
    }),
    discard: nothing,
  };
}

export function insertAttachment(db: Db, r: AttachmentRow): void {
  db.prepare(
    `insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator, recorded)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(r.id, r.kind, r.filename, r.mime, r.size, r.sha256, r.created_at, r.locator, r.recorded);
}
