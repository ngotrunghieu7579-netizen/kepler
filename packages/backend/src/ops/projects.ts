// Project operations. Shared by the MCP server and the app's back-end host.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { listDocRows } from "../db/doc-rows.js";
import { foldProjectName, oneLine } from "../db/fold.js";
import { rowToMemory } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { findProject, getProjectRow, projectNameSuggestions } from "../db/project-rows.js";
import { withWarnings } from "../db/reviews.js";
import { RESERVED } from "../docs/paths.js";
import { KeplerError } from "../errors.js";
import {
  applyBlueprint,
  assertMayCreateTopics,
  blueprintSchema,
  type CreatedTopic,
  checkBlueprint,
} from "../knowledge/project-blueprint.js";
import { type Caller, type DocEntry, type Memory, PROJECT_RAMPS, type Project } from "../types.js";

export type ProjectSummary = Project & { paths: string[]; memoryCount: number };
export interface ProjectOverview {
  project: Project;
  paths: string[];
  pinned: Memory[];
  documents: DocEntry[];
}

const colorSchema = z
  .enum(PROJECT_RAMPS)
  .describe(`The project's color ramp. One of: ${PROJECT_RAMPS.join(", ")}`);
const surfaceSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,40}$/, "A surface name is 1 to 40 lowercase letters, digits or hyphens")
  .describe(
    "The project's icon, by name (for example code, book or orbit). Leave it out for the folder",
  );
const briefWithSchema = z
  .array(z.string().trim().min(1))
  .max(50)
  .describe(
    "Other projects (name or id) whose pinned memories also go into this project's briefing",
  );

export const createProjectInput = z.object({
  name: z.string().trim().min(1).max(100).describe("The project's name, on one line"),
  description: z
    .string()
    .trim()
    .max(2_000)
    .optional()
    .describe("What the project is, shown at the top of its briefing"),
  color: colorSchema.optional(),
  surface: surfaceSchema.optional(),
  brief_with: briefWithSchema.optional(),
  blueprint: blueprintSchema.optional(),
});
export type CreateProjectInput = z.input<typeof createProjectInput>;

export const listProjectsInput = z.object({
  include_archived: z.boolean().default(false).describe("Also list archived projects"),
});
export type ListProjectsInput = z.input<typeof listProjectsInput>;

export const refInput = z.object({
  project: z.string().trim().min(1).describe("Project name or id"),
});
export type ProjectRefInput = z.input<typeof refInput>;

export const updateProjectInput = refInput.extend({
  name: z.string().trim().min(1).max(100).optional().describe("A new name, on one line"),
  description: z
    .string()
    .trim()
    .max(2_000)
    .optional()
    .describe("A new description, replacing the old one"),
  color: colorSchema.optional(),
  surface: surfaceSchema.nullable().optional().describe("Pass null to go back to the folder icon"),
  brief_with: briefWithSchema.optional().describe("Replaces the list; pass [] to clear it"),
});
export type UpdateProjectInput = z.input<typeof updateProjectInput>;

export function resolveProject(store: Store, ref: string): Project {
  const found = findProject(store.db, ref);
  if (found) return found;
  const suggestions = projectNameSuggestions(store.db, ref);
  const hint = suggestions.length ? ` Did you mean: ${suggestions.join(", ")}?` : "";
  throw new KeplerError(
    "not_found",
    `No project "${ref}".${hint} Or create it with project_create.`,
  );
}

function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // A folder named like a Windows device (con, aux, com1) trips up Explorer and backups (B-35).
  if (RESERVED.test(slug)) return `${slug}-project`;
  return slug || "project";
}

/** Project ids for the given refs, in order, without repeats. A project can't be briefed with itself. */
function resolveBriefWith(store: Store, refs: string[], selfId?: string): string[] {
  const ids: string[] = [];
  for (const ref of refs) {
    const id = resolveProject(store, ref).id;
    if (id === selfId) throw new KeplerError("invalid", "A project can't be briefed with itself.");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** A name must not be another project's name, nor its slug: either would make a ref ambiguous. */
function assertNameFree(store: Store, name: string, exceptId?: string): void {
  const wanted = foldProjectName(name);
  const rows = (
    store.db.prepare("select id, name, slug from project").all() as {
      id: string;
      name: string;
      slug: string;
    }[]
  ).filter((r) => r.id !== exceptId);
  if (rows.some((r) => foldProjectName(r.name) === wanted)) {
    throw new KeplerError("conflict", `A project named "${name}" already exists.`);
  }
  const bySlug = rows.find((r) => foldProjectName(r.slug) === wanted);
  if (bySlug) {
    throw new KeplerError(
      "conflict",
      `The name "${name}" already leads to the project "${bySlug.name}". Pick another name.`,
    );
  }
}

/** A new project, with the topics its blueprint created (only when one was given). */
export type CreatedProject = Project & { topics?: CreatedTopic[] };

export function createProject(
  store: Store,
  caller: Caller,
  raw: CreateProjectInput,
): CreatedProject {
  const input = createProjectInput.parse(raw);
  input.name = oneLine(input.name).normalize("NFC");
  const id = randomUUID();
  const now = new Date().toISOString();
  // No blueprint, or an empty one, is a project with no topics, as before: no permission check.
  const blueprint = input.blueprint ?? [];
  if (blueprint.length) {
    checkBlueprint(blueprint);
    assertMayCreateTopics(store, caller);
  }
  let topics: CreatedTopic[] | undefined;

  writeTx(store, () => {
    assertNameFree(store, input.name);
    const base = slugify(input.name);
    const taken = (s: string) => store.db.prepare("select 1 from project where slug = ?").get(s);
    let slug = base;
    for (let n = 2; taken(slug); n++) slug = `${base}-${n}`;

    const briefWith = resolveBriefWith(store, input.brief_with ?? []);

    let color = input.color;
    if (!color) {
      const used = new Set(
        (
          store.db.prepare("select color from project where archived = 0").all() as {
            color: string;
          }[]
        ).map((r) => r.color),
      );
      const count = (store.db.prepare("select count(*) as n from project").get() as { n: number })
        .n;
      color =
        PROJECT_RAMPS.find((c) => !used.has(c)) ?? PROJECT_RAMPS[count % PROJECT_RAMPS.length];
    }

    store.db
      .prepare(
        `insert into project (id, slug, name, description, color, surface, brief_with, archived, created_by, created_at, updated_at)
         values (:id, :slug, :name, :description, :color, :surface, :briefWith, 0, :caller, :now, :now)`,
      )
      .run({
        id,
        slug,
        name: input.name,
        description: input.description ?? "",
        color: color as string,
        surface: input.surface ?? null,
        briefWith: JSON.stringify(briefWith),
        caller,
        now,
      });
    if (blueprint.length) topics = applyBlueprint(store, caller, id, blueprint);
  });

  const project = getProjectRow(store.db, id) as Project;
  return topics ? { ...project, topics } : project;
}

function pathsOf(store: Store, projectId: string): string[] {
  return (
    store.db
      .prepare("select path from project_path where project_id = ? order by path")
      .all(projectId) as { path: string }[]
  ).map((r) => r.path);
}

/** Reads record nothing; the caller is taken so every op has the same shape. */
export function listProjects(
  store: Store,
  _caller: Caller,
  raw: ListProjectsInput = {},
): ProjectSummary[] {
  const input = listProjectsInput.parse(raw);
  const rows = store.db
    .prepare(
      `select id from project ${input.include_archived ? "" : "where archived = 0"}
       order by created_at, rowid`,
    )
    .all() as { id: string }[];
  const count = store.db.prepare(
    "select count(*) as n from memory where project_id = ? and archived = 0",
  );
  return rows.map(({ id }) => ({
    ...(getProjectRow(store.db, id) as Project),
    paths: pathsOf(store, id),
    memoryCount: (count.get(id) as { n: number }).n,
  }));
}

export function getProject(store: Store, _caller: Caller, raw: ProjectRefInput): ProjectOverview {
  const { project: ref } = refInput.parse(raw);
  const project = resolveProject(store, ref);
  const pinned = (
    store.db
      .prepare(
        `select * from memory where project_id = ? and pinned = 1 and archived = 0
         order by updated_at desc, rowid desc`,
      )
      .all(project.id) as Parameters<typeof rowToMemory>[0][]
  ).map(rowToMemory);
  return {
    project,
    paths: pathsOf(store, project.id),
    pinned,
    ...withWarnings(store.db, pinned),
    documents: listDocRows(store.db, project.id),
  };
}

export function updateProject(store: Store, _caller: Caller, raw: UpdateProjectInput): Project {
  const input = updateProjectInput.parse(raw);
  if (input.name !== undefined) input.name = oneLine(input.name).normalize("NFC");
  return writeTx(store, () => {
    const project = resolveProject(store, input.project);
    if (input.name !== undefined) assertNameFree(store, input.name, project.id);
    const briefWith =
      input.brief_with === undefined
        ? project.briefWith
        : resolveBriefWith(store, input.brief_with, project.id);
    store.db
      .prepare(
        `update project set name = :name, description = :description, color = :color,
           surface = :surface, brief_with = :briefWith, updated_at = :now
         where id = :id`,
      )
      .run({
        id: project.id,
        name: input.name ?? project.name,
        description: input.description ?? project.description,
        color: input.color ?? project.color,
        surface: input.surface === undefined ? project.surface : input.surface,
        briefWith: JSON.stringify(briefWith),
        now: new Date().toISOString(),
      });
    return getProjectRow(store.db, project.id) as Project;
  });
}

function setArchived(store: Store, raw: ProjectRefInput, archived: 0 | 1): Project {
  const { project: ref } = refInput.parse(raw);
  return writeTx(store, () => {
    const project = resolveProject(store, ref);
    store.db
      .prepare("update project set archived = :archived, updated_at = :now where id = :id")
      .run({ id: project.id, archived, now: new Date().toISOString() });
    return getProjectRow(store.db, project.id) as Project;
  });
}

export function archiveProject(store: Store, _caller: Caller, raw: ProjectRefInput): Project {
  return setArchived(store, raw, 1);
}

export function restoreProject(store: Store, _caller: Caller, raw: ProjectRefInput): Project {
  return setArchived(store, raw, 0);
}
