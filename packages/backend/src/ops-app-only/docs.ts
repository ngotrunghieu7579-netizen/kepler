// Document work only the app does: folding in files changed outside Kepler, the views the
// Documents screen reads, and emptying a project's recycle folder. The MCP server must never
// import this folder: Claude recycles, only the user deletes for good.
import { lstatSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  type DocRow,
  getLiveDoc,
  getVersion,
  insertDoc,
  insertVersion,
  lastVersion,
  liveDocsUnder,
  replaceChunks,
  updateDoc,
} from "../db/doc-rows.js";
import { foldName } from "../db/fold.js";
import { type Store, writeTx } from "../db/open.js";
import { chunkMarkdown, docTitle } from "../docs/chunks.js";
import { hashText, pathExists, readFileIfExists } from "../docs/files.js";
import { docRelPath, projectDir } from "../docs/paths.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import {
  type DocContent,
  listDocs,
  type ReadDocInput,
  readDoc,
  readDocInput,
} from "../ops/docs.js";
import { listProjects, resolveProject } from "../ops/projects.js";
import type { DocAuthor, DocEntry, Project } from "../types.js";

/** The longest document Kepler keeps, in characters: the same limit `doc_write` has. */
const MAX_CHARS = 200_000;
/** A file over this many bytes is over MAX_CHARS whatever it holds, so it isn't read. */
const MAX_BYTES = MAX_CHARS * 4;

const projectRef = z.object({ project: z.string().trim().min(1) });
export type DocProjectInput = z.input<typeof projectRef>;

export interface ReindexResult {
  /** Files that had no document: each is now one, at version 1. */
  adopted: number;
  /** Documents whose file changed outside Kepler: each got a new version. */
  updated: number;
  /** Files left alone, with the reason: a name Kepler can't keep, or too long. */
  skipped: { path: string; why: string }[];
}

interface Found {
  /** Relative to the project's folder, '/'-separated. */
  path: string;
  abs: string;
}

/** Every Markdown file under `dir`. Names that start with a dot are skipped: `.recycle` and the temporary files of an atomic write. */
function findMarkdown(dir: string, skipped: ReindexResult["skipped"]): Found[] {
  const found: Found[] = [];
  const walk = (abs: string, rel: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // not there, or not readable: nothing to index
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const childAbs = join(abs, entry.name);
      if (entry.isDirectory()) {
        walk(childAbs, childRel);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          found.push({ path: docRelPath(childRel), abs: childAbs });
        } catch (error) {
          skipped.push({ path: childRel, why: (error as Error).message });
        }
      }
    }
  };
  walk(dir, "");
  return found;
}

/** The file's text, or why it is left alone. Null when it went away meanwhile. */
function readForIndex(file: Found): { content: string } | { why: string } | null {
  try {
    if (statSync(file.abs).size > MAX_BYTES) return { why: "it is too long for Memento to keep" };
  } catch {
    return null;
  }
  const content = readFileIfExists(file.abs);
  if (content === null) return null;
  if (content.length > MAX_CHARS) return { why: "it is too long for Memento to keep" };
  return { content };
}

function liveByPath(store: Store, projectId: string): Map<string, DocRow> {
  return new Map(liveDocsUnder(store.db, projectId, "").map((d) => [foldName(d.path), d]));
}

/**
 * Folds one project's folder into the database: a Markdown file with no document becomes one,
 * and a document whose file no longer matches its last version gets a new version by "outside
 * editor". Nothing is written when nothing differs. A document whose file is gone is left as it
 * is (see `listProjectDocs`, which marks it missing).
 *
 * The files are compared outside any transaction first. Only if something differs is a write
 * transaction taken, and every file is read again inside it: a write by another process that was
 * half done on the first look (file replaced, rows not committed) is finished by then and is
 * not mistaken for an outside edit.
 */
function reindexProject(store: Store, project: Pick<Project, "id" | "slug">): ReindexResult {
  const result: ReindexResult = { adopted: 0, updated: 0, skipped: [] };
  const dir = projectDir(store, project);
  const files = findMarkdown(dir, result.skipped);
  if (files.length === 0) return result;

  const before = liveByPath(store, project.id);
  const differing = files.filter((file) => {
    const read = readForIndex(file);
    if (read === null) return false;
    if ("why" in read) {
      result.skipped.push({ path: file.path, why: read.why });
      return false;
    }
    return before.get(foldName(file.path))?.hash !== hashText(read.content);
  });
  if (differing.length === 0) return result;

  writeTx(store, () => {
    const db = store.db;
    const live = liveByPath(store, project.id);
    const now = new Date().toISOString();
    for (const file of differing) {
      const read = readForIndex(file);
      if (read === null || "why" in read) continue;
      const { content } = read;
      const hash = hashText(content);
      const doc = live.get(foldName(file.path));
      if (doc?.hash === hash) continue;

      const title = docTitle(content, doc?.path ?? file.path);
      let docId: string;
      let version = 1;
      if (doc) {
        docId = doc.id;
        version = (lastVersion(db, doc.id)?.version ?? 0) + 1;
        result.updated += 1;
      } else {
        docId = insertDoc(db, { projectId: project.id, path: file.path, title, hash }, now);
        result.adopted += 1;
      }
      insertVersion(
        db,
        { docId, version, content, hash, changedBy: "outside-editor", reason: null },
        now,
      );
      updateDoc(db, docId, { title, hash }, now);
      replaceChunks(db, docId, chunkMarkdown(content));
      enqueue(db, "embed_doc", { docId });
    }
  });
  return result;
}

/**
 * Re-indexes one project (by name, id or slug), or every project. Run when the folder watcher
 * reports a change, when the app starts, and before the Documents screen lists a project.
 */
export function reindexDocs(store: Store, options: { project?: string } = {}): ReindexResult {
  const projects =
    options.project === undefined
      ? listProjects(store, "user", { include_archived: true })
      : [resolveProject(store, options.project)];
  const total: ReindexResult = { adopted: 0, updated: 0, skipped: [] };
  for (const project of projects) {
    const one = reindexProject(store, project);
    total.adopted += one.adopted;
    total.updated += one.updated;
    total.skipped.push(...one.skipped);
  }
  return total;
}

/** Re-indexes the project whose folder is `slug`. A folder that belongs to no project is ignored. */
export function reindexDocsBySlug(store: Store, slug: string): ReindexResult {
  const wanted = foldName(slug);
  const project = listProjects(store, "user", { include_archived: true }).find(
    (p) => foldName(p.slug) === wanted,
  );
  return project ? reindexProject(store, project) : { adopted: 0, updated: 0, skipped: [] };
}

/** A re-index that never stops a read: a store that can't be written still lists and opens. */
function reindexQuietly(store: Store, project: Project): void {
  try {
    reindexProject(store, project);
  } catch {
    // The read that follows shows what the database has.
  }
}

/** One document in the tree. `missing`: it is live in Kepler but its file is gone from disk. */
export type DocListEntry = DocEntry & { missing: boolean };

/**
 * Every document of a project for the Documents screen, recycled ones included, after folding in
 * what changed on disk.
 */
export function listProjectDocs(store: Store, raw: DocProjectInput): DocListEntry[] {
  const project = resolveProject(store, projectRef.parse(raw).project);
  reindexQuietly(store, project);
  const dir = projectDir(store, project);
  return listDocs(store, "user", { project: project.id, include_recycled: true }).map((d) => ({
    ...d,
    missing: !d.recycled && !pathExists(join(dir, ...d.path.split("/"))),
  }));
}

/** A document as the app shows it: who made this version and when, and where the file is. */
export type DocView = DocContent & {
  changedBy: DocAuthor;
  changedAt: string;
  /** The file on disk, for Open in editor. */
  file: string;
};

/** `readDoc` for the app: the current text after folding in an outside edit, or an old version. */
export function readProjectDoc(store: Store, raw: ReadDocInput): DocView {
  const input = readDocInput.parse(raw);
  const project = resolveProject(store, input.project);
  if (input.version === undefined) reindexQuietly(store, project);
  const content = readDoc(store, "user", { ...input, project: project.id });
  const doc = getLiveDoc(store.db, project.id, content.path);
  const version = doc ? getVersion(store.db, doc.id, content.version) : undefined;
  return {
    ...content,
    changedBy: version?.changed_by ?? "user",
    changedAt: version?.created_at ?? new Date().toISOString(),
    file: join(projectDir(store, project), ...content.path.split("/")),
  };
}

/**
 * Removes a project's recycled documents for good: each one's rows, every version, its search
 * entries and vectors, links to it, and the whole `.recycle` folder. Live documents are untouched.
 * The rows go first, in one transaction. If a file then can't be removed (an editor has it open),
 * the error says so; what is left in `.recycle` is no longer a document and is never indexed.
 */
export function emptyDocRecycle(store: Store, raw: DocProjectInput): { removed: number } {
  const { project: ref } = projectRef.parse(raw);
  const { removed, dir } = writeTx(store, () => {
    const project = resolveProject(store, ref);
    const db = store.db;
    const rows = db
      .prepare("select id from document where project_id = ? and recycled = 1")
      .all(project.id) as { id: string }[];
    for (const { id } of rows) {
      db.prepare("delete from link where to_id = ? or from_id = ?").run(id, id);
      db.prepare("delete from doc_chunk where doc_id = ?").run(id);
      db.prepare("delete from doc_version where doc_id = ?").run(id);
      db.prepare("delete from document where id = ?").run(id);
    }
    return { removed: rows.length, dir: projectDir(store, project) };
  });

  const recycle = join(dir, ".recycle");
  try {
    // A link put there by hand is removed as a link, never followed.
    if (lstatSync(recycle).isSymbolicLink()) rmSync(recycle, { force: true });
    else rmSync(recycle, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw Object.assign(
        new KeplerError(
          "in_use",
          "The documents are gone from Memento, but some files in the recycle folder couldn't be removed. Try Empty again later.",
        ),
        { cause: error },
      );
    }
  }
  return { removed };
}
