import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { type Store, writeTx } from "../db/open.js";
import { isValidSessionId, resolveInside } from "../db/safe-ids.js";
import { recordParent } from "../db/session-parent.js";
import type { SessionRow } from "../db/session-rows.js";
import { upsertCapturedSession } from "../db/session-writes.js";
import { appendLog } from "../logs.js";
import { scanLines, userTypedText } from "../transcripts/read.js";

// The same agent filename can turn up in copied or forked projects. A child
// belongs to the canonical root AND must identify that root in its own messages.
function childId(root: string, agent: string) {
  return (
    "cc-agent-" +
    createHash("sha256")
      .update(JSON.stringify([root, agent]))
      .digest("hex")
  );
}

function folderFor(projects: string, root: string, source: string | null) {
  if (
    !isValidSessionId(root) ||
    !source ||
    basename(source) !== `${root}.jsonl` ||
    !resolveInside(projects, source)
  )
    return;
  const slug = dirname(source);
  if (relative(projects, dirname(slug)) !== "") return;
  const session = join(slug, root);
  const folder = join(session, "subagents");
  // lstat each level so a junction cannot redirect a sweep outside Claude's projects.
  for (const dir of [slug, session, folder])
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  return folder;
}

interface Candidate {
  agent: string;
  id: string;
  file: string;
  dest: string;
  metadata: string;
  changed: boolean;
}

function* candidates(store: Store, projects: string, root: string, source: string | null) {
  const folder = folderFor(projects, root, source);
  if (!folder) return;
  for (const name of readdirSync(folder)) {
    const agent = /^agent-([a-zA-Z0-9_-]{1,128})\.jsonl$/.exec(name)?.[1];
    if (!agent) continue;
    const id = childId(root, agent);
    const file = join(folder, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) continue;
    const metadata = join(folder, `agent-${agent}.meta.json`);
    const meta = lstatSync(metadata, { throwIfNoEntry: false });
    if (meta && !meta.isFile()) continue;
    const dest = join(store.dataDir, "transcripts", `${id}.jsonl`);
    const saved = statSync(dest, { throwIfNoEntry: false });
    const changed =
      !saved ||
      Math.max(stat.mtimeMs, meta?.mtimeMs ?? 0) > saved.mtimeMs ||
      !store.db.prepare("select 1 from session_parent where id=?").get(id);
    yield { agent, id, file, dest, metadata, changed };
  }
}

// Unchanged parents can gain new children. The sweep checks timestamps only,
// leaving the larger transcript reads to the worker under its single-writer lease.
export function hasChangedChildren(
  store: Store,
  projects: string,
  root: string,
  source: string | null,
) {
  try {
    for (const c of candidates(store, projects, root, source)) if (c.changed) return true;
  } catch {
    /* Claude may be moving a project. Try again on the next sweep. */
  }
  return false;
}

interface AgentMeta {
  description?: unknown;
  parentAgentId?: unknown;
  finished?: unknown;
  stoppedByUser?: unknown;
}
function metadata(file: string): AgentMeta {
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (data && typeof data === "object") return data;
  } catch {
    /* Older transcripts have no sidecar. */
  }
  return {};
}

function captureChild(store: Store, root: SessionRow, c: Candidate, now: Date) {
  const existing = store.db
    .prepare("select client,source_path from session where id=?")
    .get(c.id) as Pick<SessionRow, "client" | "source_path"> | undefined;
  if (existing && (existing.client !== "claude-code" || existing.source_path !== c.file)) return;
  const meta = metadata(c.metadata);
  const { entries } = scanLines(readFileSync(c.file));
  const messages = entries.filter(
    (e) =>
      e.isSidechain === true &&
      e.sessionId === root.id &&
      e.agentId === c.agent &&
      e.isMeta !== true &&
      (e.type === "user" || e.type === "assistant"),
  );
  if (!messages.length) return;
  const dates = messages.flatMap((e) =>
    typeof e.timestamp === "string" && Number.isFinite(Date.parse(e.timestamp))
      ? [e.timestamp]
      : [],
  );
  const first = messages.find((e) => e.type === "user");
  const description = typeof meta.description === "string" ? meta.description.trim() : "";
  const title = (description || (first && userTypedText(first).trim()) || "Claude Code subagent")
    .replace(/\s+/g, " ")
    .slice(0, 200);
  // Only the isolated copy has ordinary message flags. Parent readers still
  // ignore sidechains, and tool-call attribution stays with the original session.
  const content =
    messages.map((e) => JSON.stringify({ ...e, sessionId: c.id, isSidechain: false })).join("\n") +
    "\n";
  const temp = `${c.dest}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, content, { flag: "wx" });
    renameSync(temp, c.dest);
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* already renamed */
    }
  }
  const last = dates.at(-1) ?? root.last_activity_at;
  const finished = meta.finished === true || meta.stoppedByUser === true || !!root.ended_at;
  const parent =
    isValidSessionId(meta.parentAgentId) && meta.parentAgentId !== c.agent
      ? childId(root.id, meta.parentAgentId)
      : root.id;
  writeTx(store, () => {
    upsertCapturedSession(store, {
      id: c.id,
      client: "claude-code",
      cwd: root.cwd,
      sourcePath: c.file,
      transcriptPath: relative(store.dataDir, c.dest),
      transcriptBytes: Buffer.byteLength(content),
      startedAt: dates[0] ?? root.started_at,
      lastActivityAt: last,
      title,
      endedAt: finished ? (last ?? root.ended_at) : null,
      now,
    });
    if (!existing)
      store.db
        .prepare("update session set project_id=?,archived=? where id=?")
        .run(root.project_id, root.archived, c.id);
    recordParent(store.db, c.id, parent);
  });
}

export function captureClaudeChildren(store: Store, projects: string, rootId: string, now: Date) {
  const root = store.db
    .prepare(
      "select * from session where id=? and client='claude-code' and id not like 'cc-agent-%'",
    )
    .get(rootId) as SessionRow | undefined;
  if (!root) return;
  for (const c of candidates(store, projects, rootId, root.source_path)) {
    if (!c.changed) continue;
    try {
      mkdirSync(join(store.dataDir, "transcripts"), { recursive: true });
      captureChild(store, root, c, now);
    } catch (error) {
      appendLog(
        store.dataDir,
        "sessions.log",
        `Could not capture subagent ${c.agent}: ${String(error)}`,
      );
    }
  }
}
