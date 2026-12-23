// Export everything: one Markdown file per memory, and kepler-export.json with all of it.
// App-only (the MCP server never imports this folder).
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { plainError } from "../plain-errors.js";

export const exportInput = z.object({ dir: z.string().trim().min(1) });
export type ExportInput = z.input<typeof exportInput>;

export const EXPORT_JSON = "kepler-export.json";

interface MemoryRow {
  id: string;
  title: string;
  body: string;
  kind: string;
  scope: string;
  project_id: string | null;
  source: string;
  session_id: string | null;
  pinned: number;
  archived: number;
  failed_why: string | null;
  created_at: string;
  updated_at: string;
  project_name: string | null;
}

/**
 * A file-name-safe form of a title: Vietnamese and other accented letters lose their marks
 * ("Cà phê buổi sáng" becomes "ca-phe-buoi-sang", đ becomes d), everything else that is not a
 * letter or a digit becomes a hyphen. Never empty.
 */
export function fileSlug(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "memory";
}

function markdownOf(m: MemoryRow): string {
  const lines = [
    "---",
    `title: ${JSON.stringify(m.title)}`,
    `kind: ${m.kind}`,
    `project: ${m.project_name === null ? "null" : JSON.stringify(m.project_name)}`,
    `scope: ${m.scope}`,
    `source: ${m.source}`,
    `pinned: ${m.pinned === 1}`,
    ...(m.failed_why === null ? [] : [`failed_why: ${JSON.stringify(m.failed_why)}`]),
    `created: ${m.created_at}`,
    `updated: ${m.updated_at}`,
    `id: ${m.id}`,
    "---",
    "",
    m.body.trimEnd(),
    "",
  ];
  return lines.join("\n");
}

/**
 * Writes `<dir>\<title-slug>-<id>.md` for each memory that is not archived (front matter with the
 * title, kind, project and why it failed if it did, then the body) and `<dir>\kepler-export.json` with everything: every
 * memory including archived ones and each one's versions, projects with their folders, sessions
 * (without transcripts), links and documents with their current text. Returns how many files
 * it wrote.
 */
export function exportEverything(store: Store, raw: ExportInput): { files: number } {
  const { dir } = exportInput.parse(raw);
  // As the folder picker refuses: an export of everything never goes to a network share (G-27).
  // Checked first: on a Mac a \\server\share path is not absolute, and the answer stays the same.
  if (/^[\\/]{2}/.test(dir)) {
    throw new KeplerError("invalid", "Choose a folder on this PC, not a network folder.");
  }
  if (!isAbsolute(dir))
    throw new KeplerError("invalid", "Choose a full folder path to export into.");
  try {
    return writeExport(store, dir);
  } catch (error) {
    // A folder Windows won't let Kepler write, a full disk: one sentence naming the chosen folder
    // (A-I3). The raw error rides along as `cause`, for the host's log.
    const plain = plainError(error, dir);
    if (plain !== error) plain.cause = error;
    throw plain;
  }
}

function writeExport(store: Store, dir: string): { files: number } {
  mkdirSync(dir, { recursive: true });
  const { db } = store;

  const memories = db
    .prepare(
      `select m.*, p.name as project_name from memory m
       left join project p on p.id = m.project_id order by m.created_at, m.id`,
    )
    .all() as MemoryRow[];

  const used = new Set<string>();
  let files = 0;
  for (const m of memories) {
    if (m.archived === 1) continue;
    const base = `${fileSlug(m.title)}-${m.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}`;
    let name = `${base}.md`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.md`;
    used.add(name.toLowerCase());
    writeFileSync(join(dir, name), markdownOf(m), "utf8");
    files++;
  }

  const rows = (sql: string) => db.prepare(sql).all();
  const versions = db.prepare("select * from memory_version order by memory_id, version").all() as {
    memory_id: string;
  }[];
  const byMemory = new Map<string, unknown[]>();
  for (const v of versions) byMemory.set(v.memory_id, [...(byMemory.get(v.memory_id) ?? []), v]);

  const everything = {
    app: "kepler",
    format: 1,
    exportedAt: new Date().toISOString(),
    memories: memories.map(({ project_name, ...m }) => ({
      ...m,
      project: project_name,
      versions: byMemory.get(m.id) ?? [],
    })),
    projects: rows(
      "select id, slug, name, description, color, archived, created_at, updated_at from project order by name",
    ),
    projectFolders: rows("select project_id, path from project_path order by path"),
    sessions: rows(
      `select id, client, project_id, cwd, title, started_at, ended_at, summary_memory_id, archived
       from session order by started_at`,
    ),
    links: rows(
      "select from_id, to_id, to_type, kind, created_by, created_at from link order by from_id, to_id",
    ),
    documents: rows(
      `select d.id, p.slug as project, d.path, d.title, d.recycled, d.created_at, d.updated_at,
         (select content from doc_version v where v.doc_id = d.id order by v.version desc limit 1) as content
       from document d left join project p on p.id = d.project_id order by p.slug, d.path`,
    ),
  };
  writeFileSync(join(dir, EXPORT_JSON), `${JSON.stringify(everything, null, 2)}\n`, "utf8");
  return { files: files + 1 };
}
