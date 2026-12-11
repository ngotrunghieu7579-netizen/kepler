// Linked and ignored folders. Claude links a folder on disk to a project so a session started there
// is filed under it (the hook uses matchProjectForCwd).
import { statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { folderContains, matchProjectForCwd, normalizeFolder } from "../db/folders.js";
import { writeVersion } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import type { Caller } from "../types.js";
import { resolveProject } from "./projects.js";

export const linkInput = z.object({
  project: z.string().trim().min(1).describe("Project name or id"),
  path: z
    .string()
    .trim()
    .min(1)
    .describe(
      "An absolute folder path on this computer, such as C:\\Users\\me\\repo or /Users/me/repo",
    ),
});
export type LinkPathInput = z.input<typeof linkInput>;

export const ignoreInput = z.object({
  path: z
    .string()
    .trim()
    .min(1)
    .describe(
      "An absolute folder path on this computer, such as C:\\Users\\me\\scratch or /Users/me/scratch",
    ),
});
/** project_list_ignored_paths takes nothing. */
export const listIgnoredInput = z.object({});
export type IgnorePathInput = z.input<typeof ignoreInput>;

/** Files unfiled sessions inside the folder under the project and moves their memories with them. */
function fileSessions(
  store: Store,
  caller: Caller,
  project: { id: string; name: string },
  folderKey: string,
  now: string,
): number {
  const db = store.db;
  const sessions = (
    db
      .prepare("select id, cwd from session where project_id is null and cwd is not null")
      .all() as {
      id: string;
      cwd: string;
    }[]
  ).filter((s) => {
    try {
      if (!folderContains(folderKey, normalizeFolder(s.cwd).key)) return false;
      // A deeper linked or ignored folder wins: only take sessions that now resolve to this project.
      const match = matchProjectForCwd(db, s.cwd);
      return match !== null && "projectId" in match && match.projectId === project.id;
    } catch {
      return false; // a cwd that isn't an absolute path can't be inside a folder
    }
  });

  const fileSession = db.prepare(
    "update session set project_id = :project, updated_at = :now where id = :id",
  );
  const memories = db.prepare(
    `select id from memory where session_id = ? and (project_id is not ? or scope != 'project')`,
  );
  const moveMemory = db.prepare(
    `update memory set project_id = :project, scope = 'project', updated_at = :now where id = :id`,
  );
  for (const s of sessions) {
    fileSession.run({ project: project.id, now, id: s.id });
    for (const m of memories.all(s.id, project.id) as { id: string }[]) {
      moveMemory.run({ project: project.id, now, id: m.id });
      writeVersion(db, m.id, caller, `session filed under ${project.name}`);
    }
  }
  return sessions.length;
}

export interface LinkPathResult {
  project: string;
  path: string;
  movedFrom: string | null;
  filedSessions: number;
  /** Set when the folder doesn't exist yet. */
  note?: string;
}

/**
 * What linking `folder` would claim, checked on disk: a drive root claims every folder on the
 * drive and a file is never a working folder, so both are refused. A folder that doesn't exist
 * yet is allowed, with a note (B-13).
 */
function checkLinkTarget(folder: { path: string }): string | undefined {
  const root = path.win32.parse(folder.path).root;
  if (folder.path === root || folder.path === root.replace(/[\\/]+$/, "")) {
    throw new KeplerError(
      "invalid",
      `${folder.path} is a whole drive, so linking it would file every session on it under this project. Link the project's own folder instead.`,
    );
  }
  let stat: ReturnType<typeof statSync> | undefined;
  try {
    stat = statSync(folder.path, { throwIfNoEntry: false });
  } catch {
    stat = undefined; // unreadable (a file as a parent, no access): treated as not there yet
  }
  if (stat && !stat.isDirectory()) {
    throw new KeplerError(
      "invalid",
      `${folder.path} is a file, not a folder. Link the folder the project's work happens in.`,
    );
  }
  return stat
    ? undefined
    : `${folder.path} doesn't exist yet. It is linked anyway: sessions started there once it exists go to this project.`;
}

export function linkPath(store: Store, caller: Caller, raw: LinkPathInput): LinkPathResult {
  const input = linkInput.parse(raw);
  const folder = normalizeFolder(input.path);
  const note = checkLinkTarget(folder);
  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const now = new Date().toISOString();
    const existing = store.db
      .prepare(
        `select p.id, p.name, pp.path from project_path pp join project p on p.id = pp.project_id where pp.key = ?`,
      )
      .get(folder.key) as { id: string; name: string; path: string } | undefined;
    // The folder keeps the spelling it was first linked with (B-29).
    const display = existing?.path ?? folder.path;

    store.db.prepare("delete from ignored_path where key = ?").run(folder.key);
    if (existing?.id !== project.id) {
      store.db.prepare("delete from project_path where key = ?").run(folder.key);
      store.db
        .prepare("insert into project_path (key, path, project_id, created_at) values (?, ?, ?, ?)")
        .run(folder.key, display, project.id, now);
    }
    const filedSessions = fileSessions(store, caller, project, folder.key, now);
    return {
      project: project.name,
      path: display,
      movedFrom: existing && existing.id !== project.id ? existing.name : null,
      filedSessions,
      ...(note ? { note } : {}),
    };
  });
}

export function unlinkPath(store: Store, _caller: Caller, raw: LinkPathInput): void {
  const input = linkInput.parse(raw);
  const folder = normalizeFolder(input.path);
  writeTx(store, () => {
    const project = resolveProject(store, input.project);
    const done = store.db
      .prepare("delete from project_path where key = ? and project_id = ?")
      .run(folder.key, project.id);
    if (done.changes === 0) {
      throw new KeplerError("not_found", `${folder.path} is not linked to ${project.name}.`);
    }
  });
}

export function ignorePath(store: Store, _caller: Caller, raw: IgnorePathInput): { path: string } {
  const input = ignoreInput.parse(raw);
  const folder = normalizeFolder(input.path);
  return writeTx(store, () => {
    const linked = store.db
      .prepare(
        `select p.name from project_path pp join project p on p.id = pp.project_id where pp.key = ?`,
      )
      .get(folder.key) as { name: string } | undefined;
    if (linked) {
      throw new KeplerError(
        "conflict",
        `${folder.path} is linked to ${linked.name}; unlink it first.`,
      );
    }
    store.db
      .prepare(
        // The folder keeps the spelling it was first ignored with (B-29).
        `insert into ignored_path (key, path, created_at) values (?, ?, ?)
         on conflict (key) do nothing`,
      )
      .run(folder.key, folder.path, new Date().toISOString());
    const stored = store.db
      .prepare("select path from ignored_path where key = ?")
      .get(folder.key) as {
      path: string;
    };
    return { path: stored.path };
  });
}

export interface IgnoredPath {
  path: string;
  createdAt: string;
}

/** Folders told to be left alone, oldest first. The app's Settings list and project_list_ignored_paths. Reads record nothing. */
export function listIgnoredPaths(store: Store, _caller: Caller): IgnoredPath[] {
  return store.db
    .prepare("select path, created_at as createdAt from ignored_path order by created_at, key")
    .all() as IgnoredPath[];
}

export function unignorePath(store: Store, _caller: Caller, raw: IgnorePathInput): void {
  const input = ignoreInput.parse(raw);
  const folder = normalizeFolder(input.path);
  writeTx(store, () => {
    const done = store.db.prepare("delete from ignored_path where key = ?").run(folder.key);
    if (done.changes === 0) {
      throw new KeplerError("not_found", `${folder.path} is not ignored.`);
    }
  });
}
