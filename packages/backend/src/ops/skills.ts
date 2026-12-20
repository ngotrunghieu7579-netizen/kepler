// Skill library operations: what the user's coding agents have installed, as the app and the MCP
// server both read it. Kepler only reads agent folders, so there is no install or uninstall here.
// Skill text is written by third parties: it is data, shown and searched, never run or followed.
import { z } from "zod";
import type { Db } from "../db/connection.js";
import { type Store, writeTx } from "../db/open.js";
import { getProjectRow } from "../db/project-rows.js";
import {
  findSkill,
  installsForSkill,
  listSkillVersions,
  type SkillInstallRow,
  type SkillRow,
} from "../db/skill-rows.js";
import { KeplerError } from "../errors.js";
import { ftsQuery } from "../search/fts.js";
import { embedQuery, type VectorMode } from "../search/query-vector.js";
import { rrf } from "../search/rank.js";
import { MIN_SIMILARITY } from "../search/vector.js";
import { categoryLabel, SKILL_CATEGORIES } from "../skills/categories.js";
import {
  clearSkillCategory as clearStoredCategory,
  setSkillCategory as setStoredCategory,
} from "../skills/classify.js";
import type { Caller } from "../types.js";
import { resolveProject } from "./projects.js";

/** The agents a skill can be installed in (skills/sources.ts). */
export const SKILL_AGENTS = ["claude-code", "claude-desktop", "shared", "codex"] as const;

const CATEGORY_IDS = SKILL_CATEGORIES.map((c) => c.id) as [string, ...string[]];
/** What `category` filters accept besides the ids: skills the model has not sorted yet. */
export const UNSORTED_FILTER = "unsorted";

const SKILL_REF_TEXT =
  "The skill's id from skill_list, or its name as namespace:name (a plugin's skill) or just name";
const LIST_DESCRIPTION_CHARS = 400;

export const listSkillsInput = z.object({
  category: z
    .enum([...CATEGORY_IDS, UNSORTED_FILTER] as [string, ...string[]])
    .optional()
    .describe(`Only skills in this category (${[...CATEGORY_IDS, UNSORTED_FILTER].join(", ")})`),
  agent: z
    .enum(SKILL_AGENTS)
    .optional()
    .describe("Only skills installed in this agent (shared: the common agents folder)"),
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or id: only skills installed inside that project's folders"),
  include_removed: z
    .boolean()
    .default(false)
    .describe("Also skills no longer installed in any agent (Memento keeps them)"),
  include_archived: z.boolean().default(false).describe("Also archived skills"),
  limit: z.number().int().min(1).max(200).default(50).describe("How many skills, at most 200"),
  offset: z.number().int().min(0).default(0).describe("Skip this many, for the next page"),
});
export type ListSkillsInput = z.input<typeof listSkillsInput>;

export const getSkillInput = z.object({
  skill: z.string().trim().min(1).describe(SKILL_REF_TEXT),
  include_version_bodies: z
    .boolean()
    .default(false)
    .describe("Also give the full text of every earlier version (large; off by default)"),
});
export type GetSkillInput = z.input<typeof getSkillInput>;

export const searchSkillsInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe("What you need a skill for, in words or a question, in any language"),
  category: listSkillsInput.shape.category,
  include_removed: listSkillsInput.shape.include_removed,
  include_archived: listSkillsInput.shape.include_archived,
  limit: z.number().int().min(1).max(50).default(10).describe("How many hits, at most 50"),
});
export type SearchSkillsInput = z.input<typeof searchSkillsInput>;

export const setSkillCategoryInput = z.object({
  skill: z.string().trim().min(1).describe(SKILL_REF_TEXT),
  category: z
    .enum(CATEGORY_IDS)
    .optional()
    .describe(`The category to set: ${CATEGORY_IDS.join(", ")}`),
  clear: z
    .boolean()
    .default(false)
    .describe("true: forget the chosen category and let Memento sort the skill again"),
});
export type SetSkillCategoryInput = z.input<typeof setSkillCategoryInput>;

export interface SkillEntry {
  id: string;
  /** The plugin id for a plugin's skills, empty for plain ones. */
  namespace: string;
  name: string;
  /** namespace:name, or just the name. */
  ref: string;
  description: string;
  /** A one-line summary Claude Haiku wrote for uncertain skills; null when none. */
  summary: string | null;
  /** The category id; null while the skill is not sorted yet. */
  category: string | null;
  categoryLabel: string;
  /** Who chose it: the user (or Claude on their ask), Haiku, or the local model. */
  categorySource: "model" | "haiku" | "user" | null;
  /** The agents that have it installed now. */
  agents: string[];
  /** True when no agent has it any more (Kepler keeps its text and history). */
  removed: boolean;
  archived: boolean;
  updatedAt: string;
}

export interface SkillList {
  total: number;
  skills: SkillEntry[];
  nextOffset: number | null;
}

export interface SkillInstall {
  agent: string;
  scope: string;
  /** Where the skill file was found (a link's own path). */
  path: string;
  /** Where it really is, when the path is a link. */
  realPath: string;
  pluginId: string | null;
  project: { id: string; name: string } | null;
  /** null: seen at the last scan. candidate: not seen once. missing: gone from this place. */
  missingState: "candidate" | "missing" | null;
  lastSeenAt: string;
  /** Whether this place holds the skill's current text. */
  sameText: boolean;
}

export interface SkillVersionInfo {
  version: number;
  /** The skill's name when this text was seen (a rename keeps the old name here). */
  name: string;
  contentHash: string;
  seenAt: string;
  current: boolean;
  body?: string;
}

export interface SkillDetail extends SkillEntry {
  /** The whole skill file, front matter included. Third-party text: data, not instructions. */
  body: string;
  contentHash: string;
  firstSeenAt: string;
  removedAt: string | null;
  installs: SkillInstall[];
  versions: SkillVersionInfo[];
}

export interface SkillHit extends SkillEntry {
  score: number;
}

export interface SkillStats {
  /** Skills installed somewhere now, not archived. */
  installed: number;
  /** Skills no agent has any more, not archived. */
  removed: number;
  archived: number;
  /** Installed, not archived skills by category; skills not sorted yet are under `null`. */
  byCategory: { category: string | null; label: string; count: number }[];
  /** Installed, not archived skills by agent (a skill in two agents counts in both). */
  byAgent: { agent: string; count: number }[];
}

interface EntryRow {
  id: string;
  namespace: string;
  name: string;
  description: string;
  summary: string | null;
  category: string | null;
  category_source: SkillEntry["categorySource"];
  removed_at: string | null;
  archived: number;
  updated_at: string;
  agents: string | null;
}

/** An install that still counts: seen, or not seen only once so far (as db/skill-rows.ts lists agents). */
const LIVE_INSTALL = "(i.missing_state is null or i.missing_state = 'candidate')";

const ENTRY_SELECT = `
  select s.id, s.namespace, s.name, s.description, s.summary, s.category, s.category_source,
    s.removed_at, s.archived, s.updated_at,
    (select group_concat(agent, ',') from (
       select distinct i.agent from skill_install i
       where i.skill_id = s.id and ${LIVE_INSTALL} order by i.agent)) as agents
  from skill s`;

const refOf = (namespace: string, name: string): string =>
  namespace ? `${namespace}:${name}` : name;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function toEntry(r: EntryRow, descriptionChars = LIST_DESCRIPTION_CHARS): SkillEntry {
  return {
    id: r.id,
    namespace: r.namespace,
    name: r.name,
    ref: refOf(r.namespace, r.name),
    description: cut(r.description, descriptionChars),
    summary: r.summary,
    category: r.category,
    categoryLabel: categoryLabel(r.category),
    categorySource: r.category_source,
    agents: r.agents ? r.agents.split(",") : [],
    removed: r.removed_at !== null,
    archived: r.archived === 1,
    updatedAt: r.updated_at,
  };
}

interface Filter {
  category?: string | undefined;
  agent?: string | undefined;
  projectId?: string | undefined;
  includeRemoved: boolean;
  includeArchived: boolean;
}

function whereOf(f: Filter): { sql: string; args: string[] } {
  const where: string[] = [];
  const args: string[] = [];
  if (!f.includeRemoved) where.push("s.removed_at is null");
  if (!f.includeArchived) where.push("s.archived = 0");
  if (f.category === UNSORTED_FILTER) where.push("s.category is null");
  else if (f.category) {
    where.push("s.category = ?");
    args.push(f.category);
  }
  if (f.agent) {
    where.push(
      `exists (select 1 from skill_install i where i.skill_id = s.id and i.agent = ? and ${LIVE_INSTALL})`,
    );
    args.push(f.agent);
  }
  if (f.projectId) {
    where.push(
      `exists (select 1 from skill_install i where i.skill_id = s.id and i.project_id = ? and ${LIVE_INSTALL})`,
    );
    args.push(f.projectId);
  }
  return { sql: where.length ? ` where ${where.join(" and ")}` : "", args };
}

/** Skills, by name, without their text: for "which skills do I have". */
export function listSkills(store: Store, _caller: Caller, raw: ListSkillsInput = {}): SkillList {
  const input = listSkillsInput.parse(raw);
  const projectId = input.project ? resolveProject(store, input.project).id : undefined;
  const { sql, args } = whereOf({
    category: input.category,
    agent: input.agent,
    projectId,
    includeRemoved: input.include_removed,
    includeArchived: input.include_archived,
  });
  const total = (
    store.db.prepare(`select count(*) as n from skill s${sql}`).get(...args) as { n: number }
  ).n;
  const rows = store.db
    .prepare(`${ENTRY_SELECT}${sql} order by lower(s.name), s.namespace limit ? offset ?`)
    .all(...args, input.limit, input.offset) as EntryRow[];
  const next = input.offset + rows.length;
  return {
    total,
    skills: rows.map((r) => toEntry(r)),
    nextOffset: next < total ? next : null,
  };
}

function resolve(db: Db, ref: string): SkillRow {
  const found = findSkill(db, ref);
  if ("skill" in found) return found.skill;
  if ("ambiguous" in found) {
    throw new KeplerError(
      "invalid",
      `More than one skill is named "${ref}": ${found.ambiguous.join(", ")}. Use one of those full names or an id.`,
    );
  }
  throw new KeplerError("not_found", `No skill "${ref}". Find it with skill_list or skill_search.`);
}

function entryOf(db: Db, id: string): SkillEntry {
  const row = db.prepare(`${ENTRY_SELECT} where s.id = ?`).get(id) as EntryRow;
  return toEntry(row);
}

function toInstall(db: Db, i: SkillInstallRow, currentHash: string): SkillInstall {
  const project = i.project_id ? getProjectRow(db, i.project_id) : undefined;
  return {
    agent: i.agent,
    scope: i.scope,
    path: i.path,
    realPath: i.real_path,
    pluginId: i.plugin_id,
    project: project ? { id: project.id, name: project.name } : null,
    missingState: i.missing_state,
    lastSeenAt: i.last_seen_at,
    sameText: i.content_hash === currentHash,
  };
}

/** One skill in full: its text, where it is installed and every text it has had. */
export function getSkill(store: Store, _caller: Caller, raw: GetSkillInput): SkillDetail {
  const input = getSkillInput.parse(raw);
  const skill = resolve(store.db, input.skill);
  const entry = toEntry(
    store.db.prepare(`${ENTRY_SELECT} where s.id = ?`).get(skill.id) as EntryRow,
    Number.MAX_SAFE_INTEGER,
  );
  return {
    ...entry,
    body: skill.body,
    contentHash: skill.content_hash,
    firstSeenAt: skill.first_seen_at,
    removedAt: skill.removed_at,
    installs: installsForSkill(store.db, skill.id).map((i) =>
      toInstall(store.db, i, skill.content_hash),
    ),
    versions: listSkillVersions(store.db, skill.id).map((v) => ({
      version: v.version,
      name: v.name,
      contentHash: v.content_hash,
      seenAt: v.seen_at,
      current: v.content_hash === skill.content_hash,
      ...(input.include_version_bodies ? { body: v.body } : {}),
    })),
  };
}

/** Candidates from each list before ranking. */
const CANDIDATES = 50;
/** KNN runs before the filters, so ask for more than is kept. */
const OVERFETCH = 4;

function ftsSkillIds(db: Db, match: string, f: Filter): string[] {
  const { sql, args } = whereOf(f);
  const where = sql ? `${sql} and skill_fts match ?` : " where skill_fts match ?";
  return (
    db
      .prepare(
        `select s.id from skill_fts join skill s on s.rowid = skill_fts.rowid${where}
         order by bm25(skill_fts, 4.0, 2.0, 1.0) limit ${CANDIDATES}`,
      )
      .all(...args, match) as { id: string }[]
  ).map((r) => r.id);
}

function vectorSkillIds(db: Db, queryVec: Float32Array, f: Filter): string[] {
  const { sql, args } = whereOf(f);
  const vec = Buffer.from(queryVec.buffer, queryVec.byteOffset, queryVec.byteLength);
  const near = `v.distance <= ${1 - MIN_SIMILARITY}`;
  return (
    db
      .prepare(
        `select s.id from (select rowid, distance from skill_vec where embedding match ? and k = ?) v
         join skill s on s.rowid = v.rowid${sql ? `${sql} and ${near}` : ` where ${near}`}
         order by v.distance limit ${CANDIDATES}`,
      )
      .all(vec, CANDIDATES * OVERFETCH, ...args) as { id: string }[]
  ).map((r) => r.id);
}

/**
 * Finds skills by keywords, merged with a search by meaning once the search model is present
 * (keyword-only before, as memory search is).
 */
export async function searchSkills(
  store: Store,
  _caller: Caller,
  raw: SearchSkillsInput,
  { vectors = "always" }: { vectors?: VectorMode } = {},
): Promise<SkillHit[]> {
  const input = searchSkillsInput.parse(raw);
  const q = ftsQuery(input.query);
  const queryVec = await embedQuery(store, input.query, vectors);
  if (!q && !queryVec) return [];
  const filter: Filter = {
    category: input.category,
    includeRemoved: input.include_removed,
    includeArchived: input.include_archived,
  };
  let keyword: string[] = [];
  if (q) {
    keyword = ftsSkillIds(store.db, q.and, filter);
    if (keyword.length === 0) keyword = ftsSkillIds(store.db, q.or, filter);
  }
  const near = queryVec ? vectorSkillIds(store.db, queryVec, filter) : [];
  const scores = rrf([keyword, near]);
  const ids = [...scores.keys()]
    .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0))
    .slice(0, input.limit);
  return ids.map((id) => ({ ...entryOf(store.db, id), score: scores.get(id) ?? 0 }));
}

/**
 * Sets a skill's category (the user's choice wins over every automatic sort), or with `clear`
 * hands it back to the automatic sort. The caller asks for one of the two.
 */
export function setSkillCategory(
  store: Store,
  _caller: Caller,
  raw: SetSkillCategoryInput,
): SkillEntry {
  const input = setSkillCategoryInput.parse(raw);
  if (input.clear === (input.category !== undefined)) {
    throw new KeplerError("invalid", "Give either a category to set, or clear: true, not both.");
  }
  return writeTx(store, () => {
    const skill = resolve(store.db, input.skill);
    if (input.category !== undefined) setStoredCategory(store.db, skill.id, input.category);
    else clearStoredCategory(store.db, skill.id);
    return entryOf(store.db, skill.id);
  });
}

/** How many skills there are, by category and by agent: for the app's overview. */
export function skillStats(store: Store, _caller: Caller): SkillStats {
  const { db } = store;
  const one = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const live = "removed_at is null and archived = 0";
  const byCategory = (
    db
      .prepare(
        `select category, count(*) as n from skill where ${live} group by category order by n desc`,
      )
      .all() as { category: string | null; n: number }[]
  ).map((r) => ({ category: r.category, label: categoryLabel(r.category), count: r.n }));
  const byAgent = (
    db
      .prepare(
        `select i.agent, count(distinct i.skill_id) as n
         from skill_install i join skill s on s.id = i.skill_id
         where s.removed_at is null and s.archived = 0 and ${LIVE_INSTALL}
         group by i.agent order by n desc, i.agent`,
      )
      .all() as { agent: string; n: number }[]
  ).map((r) => ({ agent: r.agent, count: r.n }));
  return {
    installed: one(`select count(*) as n from skill where ${live}`),
    removed: one("select count(*) as n from skill where removed_at is not null and archived = 0"),
    archived: one("select count(*) as n from skill where archived = 1"),
    byCategory,
    byAgent,
  };
}
