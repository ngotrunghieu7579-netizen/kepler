// The backstop sweep: finds Claude Code transcripts the hooks missed or that changed since their
// last capture, and queues a `capture_session` job for each. Runs at the start of every worker drain.
import { type Dirent, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectsDir, codexSessionsDir } from "../claude-paths.js";
import { readConfig } from "../config.js";
import { folderContains, normalizeFolder } from "../db/folders.js";
import { getMeta, setMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { isValidSessionId } from "../db/safe-ids.js";
import { enqueue } from "../jobs/queue.js";
import { codexMetaOf, isCodexImport } from "../transcripts/codex.js";
import { readTranscriptFile, readTranscriptMeta, scanLines } from "../transcripts/read.js";

import { hasChangedChildren } from "./claude-subagents.js";

export interface SweepOptions {
  now?: Date;
  projectsDir?: string;
  /** Codex's sessions folder. Defaults to `<codex home>/sessions`. */
  codexSessionsDir?: string;
}

const HOUR_MS = 3_600_000;
export const SWEEP_EVERY_MS = 15 * 60_000;

interface SessionState {
  cwd: string | null;
  source_path: string | null;
  ended_at: string | null;
  transcript_bytes: number;
  last_activity_at: string | null;
  updated_at: string;
}

/** True when `cwd` is the data folder or inside it (the summarizer runs in `<data>\summarizer\`). Case-insensitive. */
function insideDataDir(cwd: string | undefined, dataDir: string): boolean {
  if (!cwd) return false;
  try {
    return folderContains(normalizeFolder(dataDir).key, normalizeFolder(cwd).key);
  } catch {
    return false; // a relative cwd or an odd data folder: not ours to skip
  }
}

/** The top-level `<id>.jsonl` files of each project folder. Subfolders and other files are ignored. */
function listTranscripts(projectsDir: string): { id: string; file: string }[] {
  const found: { id: string; file: string }[] = [];
  let folders: string[];
  try {
    folders = readdirSync(projectsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return found;
  }
  for (const folder of folders) {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(projectsDir, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".jsonl")) {
        found.push({
          id: e.name.slice(0, -".jsonl".length),
          file: join(projectsDir, folder, e.name),
        });
      }
    }
  }
  return found;
}

/** Every `rollout-*.jsonl` under Codex's `sessions/YYYY/MM/DD/` folders. Archived (`.zst`) ones are not read. */
function listCodexRollouts(sessionsDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (depth < 3 && e.isDirectory()) walk(path, depth + 1);
      else if (depth === 3 && e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) found.push(path);
    }
  };
  walk(sessionsDir, 0);
  return found;
}

/**
 * The Codex rollouts as sessions: id from their `session_meta` line. Unlinked subagent threads and Codex's
 * imports of other agents' sessions are left out, and so is anything that cannot be read.
 */
function listCodexSessions(sessionsDir: string): { id: string; file: string; cwd?: string }[] {
  const found: { id: string; file: string; cwd?: string }[] = [];
  for (const file of listCodexRollouts(sessionsDir)) {
    try {
      const { entries } = scanLines(readTranscriptFile(file));
      const meta = entries[0] ? codexMetaOf(entries[0]) : undefined;
      if (!meta?.id || (meta.subagent && !meta.parentSessionId) || isCodexImport(entries)) continue;
      found.push({ id: meta.id, file, ...(meta.cwd ? { cwd: meta.cwd } : {}) });
    } catch {
      // Missing, empty or being written: the next sweep tries again.
    }
  }
  return found;
}

/** Queues captures for new, changed and idle sessions and writes meta.last_sweep_at. */
export function sweep(store: Store, options: SweepOptions = {}): { queued: number } {
  const now = options.now ?? new Date();
  const { db } = store;
  const idleMs = readConfig(store.dataDir).summarizer.idleHours * HOUR_MS;
  const state = db.prepare(
    `select cwd, source_path, ended_at, transcript_bytes, last_activity_at, updated_at
     from session where id = ?`,
  );

  const toCapture: { id: string; file: string; recordSource: boolean; codex?: true }[] = [];
  const projects = options.projectsDir ?? claudeProjectsDir();
  const claude = listTranscripts(projects);
  const codex = listCodexSessions(options.codexSessionsDir ?? codexSessionsDir()).map((c) => ({
    ...c,
    codex: true as const,
  }));
  for (const found of [...claude, ...codex]) {
    const { id, file } = found;
    const isCodex = "codex" in found;
    if (!isValidSessionId(id)) continue; // not a session id: never a row or a file name
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(file);
    } catch {
      continue;
    }
    const row = state.get(id) as SessionState | undefined;
    if (!row) {
      // Unknown to Kepler: skip the summarizer's own sessions and files with nothing readable.
      try {
        const meta = readTranscriptMeta(file);
        if (insideDataDir(meta.cwd, store.dataDir) || meta.entries === 0) continue;
      } catch {
        continue;
      }
      toCapture.push({ id, file, recordSource: false, ...(isCodex ? { codex: true } : {}) });
      continue;
    }
    if (insideDataDir(row.cwd ?? undefined, store.dataDir)) continue;
    const idle =
      row.ended_at === null &&
      row.last_activity_at !== null &&
      now.getTime() - Date.parse(row.last_activity_at) >= idleMs;
    // The capture sets updated_at after it has read the file, so a file written since then is newer.
    const changed = stat.size !== row.transcript_bytes || stat.mtimeMs > Date.parse(row.updated_at);
    if (changed || idle)
      toCapture.push({
        id,
        file,
        recordSource: row.source_path === null,
        ...(isCodex ? { codex: true } : {}),
      });
  }

  const childrenOnly = changedClaudeRoots(store, projects, new Set(toCapture.map((c) => c.id)));
  writeTx(store, () => {
    for (const r of childrenOnly)
      enqueue(db, "capture_session", { sessionId: r.id, childrenOnly: true });
    for (const c of toCapture) {
      if (c.recordSource) {
        db.prepare("update session set source_path = ? where id = ? and source_path is null").run(
          c.file,
          c.id,
        );
      }
      enqueue(
        db,
        "capture_session",
        c.codex ? { sessionId: c.id, client: "codex" } : { sessionId: c.id },
      );
    }
    setMeta(db, "last_sweep_at", now.toISOString());
  });
  return { queued: toCapture.length + childrenOnly.length };
}

function changedClaudeRoots(store: Store, projects: string, scheduled: ReadonlySet<string>) {
  // A hook may already know the root even after Claude removed its top-level
  // transcript. Always use that recorded source, never a second project's copy.
  const { db } = store;
  const roots = db
    .prepare(
      "select id,source_path,cwd from session where client='claude-code' and source_path is not null and id not like 'cc-agent-%'",
    )
    .all() as { id: string; source_path: string; cwd: string | null }[];
  // A user may have worked in the data directory. The Claude startup hook
  // never briefs Kepler's own summarizer. Require that proof for these roots
  // and always exclude the summarizer workspace itself.
  const hook = db.prepare(
    "select 1 from session_briefing where session_id=? and source='hook' limit 1",
  );
  return roots.filter((r) => {
    if (scheduled.has(r.id)) return false;
    const cwd = r.cwd ?? undefined;
    if (
      insideDataDir(cwd, store.dataDir) &&
      (insideDataDir(cwd, join(store.dataDir, "summarizer")) || !hook.get(r.id))
    )
      return false;
    return hasChangedChildren(store, projects, r.id, r.source_path);
  });
}

// An upgrade may have no pending jobs to start a worker. Check only known
// Claude roots so an idle install discovers older subagents on its first launch.
export function queueClaudeChildren(store: Store, projects = claudeProjectsDir()) {
  if (store.readOnly) return 0;
  const roots = changedClaudeRoots(store, projects, new Set());
  if (!roots.length) return 0;
  return writeTx(
    store,
    () =>
      roots.filter((r) =>
        enqueue(store.db, "capture_session", { sessionId: r.id, childrenOnly: true }),
      ).length,
  );
}

/** Runs the sweep unless one ran in the last 15 minutes. Returns null when it did not run. */
export function sweepIfDue(
  store: Store,
  options: SweepOptions & { everyMs?: number } = {},
): { queued: number } | null {
  const now = options.now ?? new Date();
  const last = getMeta(store.db, "last_sweep_at");
  const lastMs = last ? Date.parse(last) : Number.NaN;
  if (Number.isFinite(lastMs) && now.getTime() - lastMs < (options.everyMs ?? SWEEP_EVERY_MS)) {
    return null;
  }
  return sweep(store, options);
}
