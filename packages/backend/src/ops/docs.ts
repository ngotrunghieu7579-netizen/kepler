// Document operations. Shared by the MCP server and the app's back-end host.
// The file on disk is a document's current version; doc_version holds the history.
import { join } from "node:path";
import { z } from "zod";
import {
  getLiveDoc,
  getVersion,
  insertDoc,
  insertVersion,
  lastVersion,
  latestRecycledDoc,
  listDocRows,
  listVersions,
  liveDocsUnder,
  recycledPathTaken,
  replaceChunks,
  setDocPath,
  setDocRecycled,
  updateDoc,
} from "../db/doc-rows.js";
import { assertWritable, type Store, writeTx } from "../db/open.js";
import { chunkMarkdown, docTitle } from "../docs/chunks.js";
import {
  fsErrorText,
  hashText,
  movePath,
  pathBlocker,
  pathExists,
  readFileIfExists,
  writeFileAtomic,
} from "../docs/files.js";
import { docRelPath, projectDir } from "../docs/paths.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import type { Caller, DocAuthor, DocEntry } from "../types.js";
import { resolveProject } from "./projects.js";

const projectField = z.string().trim().min(1).describe("Project name or id");
const pathField = z.string().min(1).describe("Path inside the project, e.g. Plans/v1.md");

export const writeDocInput = z.object({
  project: projectField,
  path: pathField,
  content: z
    .string()
    .max(200_000)
    .describe("The whole Markdown text, at most 200,000 characters; it replaces what is there"),
  reason: z.string().trim().max(500).optional().describe("Why it changed, kept in the history"),
  expected_version: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Write only if the document is still at this version (from doc_read). 0: only if it does not exist yet",
    ),
});
export type WriteDocInput = z.input<typeof writeDocInput>;

export const readDocInput = z.object({
  project: projectField,
  path: pathField,
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("An earlier version to read, from doc_history; leave out for the current text"),
});
export type ReadDocInput = z.input<typeof readDocInput>;

export const listDocsInput = z.object({
  project: projectField,
  folder: z
    .string()
    .min(1)
    .optional()
    .describe("Only documents inside this folder, e.g. Plans; the list is flat, with full paths"),
  include_recycled: z.boolean().default(false).describe("Also list deleted documents"),
});
export type ListDocsInput = z.input<typeof listDocsInput>;

export const docRefInput = z.object({ project: projectField, path: pathField });
export type DocRefInput = z.input<typeof docRefInput>;

export const restoreDocVersionInput = docRefInput.extend({
  version: z.number().int().min(1).describe("The version to put back, from doc_history"),
});
export type RestoreDocVersionInput = z.input<typeof restoreDocVersionInput>;

export const moveDocInput = z.object({ project: projectField, from: pathField, to: pathField });
export type MoveDocInput = z.input<typeof moveDocInput>;

export interface WriteDocResult {
  path: string;
  version: number;
  created: boolean;
}

export interface DocContent {
  path: string;
  title: string;
  content: string;
  version: number;
}

export interface DocVersionEntry {
  version: number;
  changedBy: DocAuthor;
  reason: string | null;
  createdAt: string;
  preview: string;
}

/** What a refused write says about the document as it is now. */
export interface DocCurrent {
  version: number;
  changedBy: DocAuthor;
  changedAt: string;
}

function changedElsewhere(current: DocCurrent | null): KeplerError {
  return new KeplerError(
    "changed_elsewhere",
    current
      ? "This document changed since you opened it. Nothing was saved."
      : "This document does not exist any more. Nothing was saved.",
    { current },
  );
}

/**
 * Runs a file-system step for the document at `rel`. An error Claude can act on becomes one
 * sentence about `rel`; the raw error, with the data folder's absolute path, never reaches it.
 */
function onDisk<T>(rel: string, step: () => T, after = " Nothing was saved."): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof KeplerError) throw error;
    const text = fsErrorText(error, rel);
    if (text) throw new KeplerError("conflict", `${text}${after}`);
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "an error";
    throw new KeplerError("conflict", `Memento couldn't use "${rel}" on disk (${code}).${after}`);
  }
}

function notFound(path: string): KeplerError {
  return new KeplerError("not_found", `No document "${path}" in that project.`);
}

export function writeDoc(store: Store, caller: Caller, raw: WriteDocInput): WriteDocResult {
  // Read-only first: nothing touches the file system before this check passes.
  assertWritable(store);
  const input = writeDocInput.parse(raw);
  const requested = docRelPath(input.path);
  const { content } = input;
  const reason = input.reason ?? null;

  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const db = store.db;
    const existing = getLiveDoc(db, project.id, requested);
    // Windows paths ignore case: a write to a differently-cased path updates the same document.
    const path = existing?.path ?? requested;
    const dir = projectDir(store, project);
    const abs = join(dir, ...path.split("/"));
    const blocked = onDisk(path, () => pathBlocker(dir, path, "document"));
    if (blocked) throw new KeplerError("conflict", blocked);
    const now = new Date().toISOString();
    const hash = hashText(content);
    const disk = onDisk(path, () => readFileIfExists(abs));
    const diskHash = disk === null ? null : hashText(disk);

    let docId: string;
    const last = existing ? lastVersion(db, existing.id) : undefined;
    let version = last?.version ?? 0;

    if (input.expected_version !== undefined) {
      // An edit made outside Kepler that the re-index has not recorded yet counts as a version of
      // its own, the one doc_read reports (B-5); the write below keeps it in the history first.
      const outsideEdit = disk !== null && last !== undefined && diskHash !== last.hash;
      const unexpectedFile = disk !== null && !existing;
      const current: DocCurrent | null = last
        ? {
            version: outsideEdit ? last.version + 1 : last.version,
            changedBy: outsideEdit ? "outside-editor" : last.changed_by,
            changedAt: outsideEdit ? now : last.created_at,
          }
        : unexpectedFile
          ? { version: 1, changedBy: "outside-editor", changedAt: now }
          : null;
      if ((current?.version ?? 0) !== input.expected_version) {
        if (input.expected_version === 0 && current) {
          // Still changed_elsewhere: the app's New document reads that code as "the name is taken".
          throw new KeplerError(
            "changed_elsewhere",
            `"${path}" already exists (version ${current.version}). Nothing was saved. Read it with doc_read, or pass expected_version ${current.version} to replace it.`,
            { current },
          );
        }
        throw changedElsewhere(current);
      }
    }

    if (existing) {
      docId = existing.id;
      if (last && hash === last.hash && diskHash === last.hash) {
        return { path, version: last.version, created: false }; // nothing to write
      }
    } else {
      docId = insertDoc(
        db,
        { projectId: project.id, path, title: docTitle(content, path), hash },
        now,
      );
    }

    // The file was changed outside Kepler: keep that content as its own version first.
    if (disk !== null && diskHash !== last?.hash) {
      version += 1;
      insertVersion(
        db,
        {
          docId,
          version,
          content: disk,
          hash: diskHash as string,
          changedBy: "outside-editor",
          reason: null,
        },
        now,
      );
    }

    version += 1;
    insertVersion(db, { docId, version, content, hash, changedBy: caller, reason }, now);
    updateDoc(db, docId, { title: docTitle(content, path), hash }, now);
    replaceChunks(db, docId, chunkMarkdown(content));
    enqueue(db, "embed_doc", { docId });

    // Last, so a failure here rolls the database back.
    onDisk(path, () => writeFileAtomic(abs, content));
    return { path, version, created: !existing };
  });
}

export function readDoc(store: Store, _caller: Caller, raw: ReadDocInput): DocContent {
  const input = readDocInput.parse(raw);
  const requested = docRelPath(input.path);
  const project = resolveProject(store, input.project);
  const doc = getLiveDoc(store.db, project.id, requested);
  if (!doc) throw notFound(requested);
  const path = doc.path;

  if (input.version !== undefined) {
    const v = getVersion(store.db, doc.id, input.version);
    if (!v)
      throw new KeplerError("not_found", `Document "${path}" has no version ${input.version}.`);
    return { path, title: docTitle(v.content, path), content: v.content, version: v.version };
  }
  const content = onDisk(
    path,
    () => readFileIfExists(join(projectDir(store, project), ...path.split("/"))),
    "",
  );
  if (content === null) {
    throw new KeplerError(
      "not_found",
      `Document "${path}" is missing on disk. Its history is kept: read an older version, or write it again.`,
    );
  }
  const last = lastVersion(store.db, doc.id);
  // A file edited outside Kepler and not re-indexed yet is one version past the last one kept: the
  // number a write gives that edit, so passing it as expected_version works (B-5).
  const outsideEdit = last !== undefined && hashText(content) !== last.hash;
  const version = last ? last.version + (outsideEdit ? 1 : 0) : 0;
  return { path, title: docTitle(content, path), content, version };
}

export function listDocs(store: Store, _caller: Caller, raw: ListDocsInput): DocEntry[] {
  const input = listDocsInput.parse(raw);
  const project = resolveProject(store, input.project);
  const folder =
    input.folder === undefined ? undefined : docRelPath(input.folder, { folder: true });
  return listDocRows(store.db, project.id, { folder, includeRecycled: input.include_recycled });
}

export function docHistory(store: Store, _caller: Caller, raw: DocRefInput): DocVersionEntry[] {
  const input = docRefInput.parse(raw);
  const path = docRelPath(input.path);
  const project = resolveProject(store, input.project);
  const doc = getLiveDoc(store.db, project.id, path);
  if (!doc) throw notFound(path);
  return listVersions(store.db, doc.id).map((v) => ({
    version: v.version,
    changedBy: v.changed_by,
    reason: v.reason,
    createdAt: v.created_at,
    preview: v.content.slice(0, 200),
  }));
}

export function restoreDocVersion(
  store: Store,
  caller: Caller,
  raw: RestoreDocVersionInput,
): WriteDocResult {
  const input = restoreDocVersionInput.parse(raw);
  const old = readDoc(store, caller, input);
  return writeDoc(store, caller, {
    project: input.project,
    path: old.path,
    content: old.content,
    reason: `restored version ${input.version}`,
  });
}

function conflict(path: string): KeplerError {
  return new KeplerError("conflict", `"${path}" is already taken. Pick another path.`);
}

const toAbs = (dir: string, path: string) => join(dir, ...path.split("/"));

/** Moves a document (file to file) or a folder of documents (folder to folder). */
export function moveDoc(
  store: Store,
  _caller: Caller,
  raw: MoveDocInput,
): { from: string; to: string; moved: number; note?: string } {
  assertWritable(store);
  const input = moveDocInput.parse(raw);
  const isFolder = !/\.md$/i.test(input.from.trim());
  if (isFolder === /\.md$/i.test(input.to.trim())) {
    throw new KeplerError(
      "invalid",
      "Move a document to a .md path, or a folder to a folder path.",
    );
  }
  const from = docRelPath(input.from, { folder: isFolder });
  const to = docRelPath(input.to, { folder: isFolder });
  const caseOnly = from.toLowerCase() === to.toLowerCase();

  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const db = store.db;
    const dir = projectDir(store, project);
    const now = new Date().toISOString();

    let docs: { id: string; path: string }[];
    if (isFolder) {
      if (to.toLowerCase().startsWith(`${from.toLowerCase()}/`)) {
        throw new KeplerError("invalid", "A folder cannot be moved into itself.");
      }
      docs = liveDocsUnder(db, project.id, `${from}/`);
      if (docs.length === 0)
        throw new KeplerError("not_found", `No documents in folder "${from}".`);
      if (!caseOnly) {
        if (liveDocsUnder(db, project.id, `${to}/`).length > 0) throw conflict(to);
        if (pathExists(toAbs(dir, to))) throw conflict(to);
      }
    } else {
      const doc = getLiveDoc(db, project.id, from);
      if (!doc) throw notFound(from);
      docs = [doc];
      if (!caseOnly) {
        if (getLiveDoc(db, project.id, to)) throw conflict(to);
        if (pathExists(toAbs(dir, to))) throw conflict(to);
      }
    }

    const sourceRoot = isFolder ? from : (docs[0] as { path: string }).path;
    // Already there, spelled the same: nothing to move, and the result says so (B-27).
    if (sourceRoot === to) {
      return { from, to, moved: 0, note: `"${to}" is already at that path, so nothing moved.` };
    }
    if (!caseOnly) {
      const blocked = onDisk(to, () => pathBlocker(dir, to, isFolder ? "folder" : "document"));
      if (blocked) throw new KeplerError("conflict", blocked);
    }
    for (const d of docs) {
      setDocPath(db, d.id, isFolder ? to + d.path.slice(sourceRoot.length) : to, now);
    }
    // Last, so a failure here rolls the database back.
    onDisk(to, () => movePath(toAbs(dir, sourceRoot), toAbs(dir, to)), " Nothing was moved.");
    return { from, to, moved: docs.length };
  });
}

function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d+Z$/, "")
    .replace(/[-:T]/g, "");
}

/** Moves a document's file to the project's .recycle folder. History and chunks are kept. */
export function deleteDoc(
  store: Store,
  _caller: Caller,
  raw: DocRefInput,
): { path: string; recycledPath: string } {
  assertWritable(store);
  const input = docRefInput.parse(raw);
  const requested = docRelPath(input.path);

  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const db = store.db;
    const dir = projectDir(store, project);
    const doc = getLiveDoc(db, project.id, requested);
    if (!doc) throw notFound(requested);

    const taken = (rel: string) =>
      recycledPathTaken(db, project.id, rel) || pathExists(toAbs(dir, rel));
    let recycledPath = `.recycle/${doc.path}`;
    if (taken(recycledPath)) {
      const base = doc.path.replace(/\.md$/i, "");
      let when = new Date();
      recycledPath = `.recycle/${base}.${stamp(when)}.md`;
      while (taken(recycledPath)) {
        when = new Date(when.getTime() + 1000);
        recycledPath = `.recycle/${base}.${stamp(when)}.md`;
      }
    }
    setDocRecycled(db, doc.id, recycledPath, new Date().toISOString());
    // Last, so a failure here rolls the database back.
    onDisk(
      doc.path,
      () => {
        if (pathExists(toAbs(dir, doc.path))) {
          movePath(toAbs(dir, doc.path), toAbs(dir, recycledPath));
        } else {
          // The file was removed outside Kepler: the recycle folder gets the last version kept, so
          // Restore still brings a file back.
          writeFileAtomic(toAbs(dir, recycledPath), lastVersion(db, doc.id)?.content ?? "");
        }
      },
      " Nothing was deleted.",
    );
    return { path: doc.path, recycledPath };
  });
}

/** Brings the most recently recycled document with this original path back. */
export function restoreDoc(store: Store, _caller: Caller, raw: DocRefInput): { path: string } {
  assertWritable(store);
  const input = docRefInput.parse(raw);
  const requested = docRelPath(input.path);

  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const db = store.db;
    const dir = projectDir(store, project);
    const doc = latestRecycledDoc(db, project.id, requested);
    if (!doc || doc.recycled_path === null) {
      throw new KeplerError("not_found", `No recycled document "${requested}" in that project.`);
    }
    if (getLiveDoc(db, project.id, doc.path) || pathExists(toAbs(dir, doc.path))) {
      throw conflict(doc.path);
    }
    setDocRecycled(db, doc.id, null, new Date().toISOString());
    // Last, so a failure here rolls the database back.
    enqueue(db, "embed_doc", { docId: doc.id });
    const recycled = doc.recycled_path;
    onDisk(
      doc.path,
      () => movePath(toAbs(dir, recycled), toAbs(dir, doc.path)),
      " Nothing was restored.",
    );
    return { path: doc.path };
  });
}

export const editDocInput = z.object({
  project: projectField,
  path: pathField,
  edits: z
    .array(
      z.object({
        old_text: z.string().min(1).describe("Text that occurs exactly once in the document"),
        new_text: z.string().describe("What replaces it; empty deletes it"),
      }),
    )
    .min(1)
    .max(50)
    .describe("Applied in order, each to the text the edits before it left"),
  reason: z.string().trim().max(500).optional().describe("Why it changed, kept in the history"),
  expected_version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Edit only if the document is still at this version (from doc_read)"),
});
export type EditDocInput = z.input<typeof editDocInput>;

function occurrences(text: string, part: string): number {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n += 1;
  return n;
}

/**
 * Changes parts of a document without sending it whole: each old_text must occur exactly once.
 * The edits apply to the file as it is on disk (what doc_read returns), then go through writeDoc,
 * so history, search and the version check work as for any write. One failed edit writes nothing.
 */
export function editDoc(store: Store, caller: Caller, raw: EditDocInput): WriteDocResult {
  assertWritable(store);
  const input = editDocInput.parse(raw);
  const current = readDoc(store, caller, { project: input.project, path: input.path });
  // A stale version is the reason to give, before any old_text is looked for (B-24). writeDoc
  // checks again inside its transaction.
  if (input.expected_version !== undefined && input.expected_version !== current.version) {
    const doc = getLiveDoc(store.db, resolveProject(store, input.project).id, current.path);
    const last = doc ? lastVersion(store.db, doc.id) : undefined;
    const kept = last?.version === current.version;
    throw changedElsewhere({
      version: current.version,
      changedBy: kept && last ? last.changed_by : "outside-editor",
      changedAt: kept && last ? last.created_at : new Date().toISOString(),
    });
  }
  let content = current.content;
  // A file saved with Windows line endings is matched against edits written with plain ones.
  const crlf = content.includes("\r\n");
  input.edits.forEach((edit, i) => {
    let { old_text: from, new_text: to } = edit;
    if (crlf && occurrences(content, from) === 0) {
      from = from.replace(/\r?\n/g, "\r\n");
      to = to.replace(/\r?\n/g, "\r\n");
    }
    const n = occurrences(content, from);
    if (n !== 1) {
      throw new KeplerError(
        "invalid",
        n === 0
          ? `Edit ${i + 1}: old_text was not found in "${current.path}". Nothing was saved; read it again with doc_read.`
          : `Edit ${i + 1}: old_text occurs ${n} times in "${current.path}". Include more of the text around it so it occurs once. Nothing was saved.`,
      );
    }
    content = content.replace(from, () => to);
  });
  return writeDoc(store, caller, {
    project: input.project,
    path: current.path,
    content,
    reason: input.reason,
    expected_version: input.expected_version,
  });
}
