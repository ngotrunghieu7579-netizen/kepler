import { z } from "zod";
import type { Store } from "../db/open.js";
import { topicSignature } from "../db/topic-signature.js";
import { topicTree } from "../db/topic-tree.js";
import { topicRows } from "../db/topics.js";
import { KeplerError } from "../errors.js";
import { type Connection, evidence } from "../knowledge/evidence.js";
import { mentions } from "../knowledge/mentions.js";
import { loadSources } from "../knowledge/sources.js";
import { briefs, discover, subjects, suggestLinks } from "../knowledge/subjects.js";
import {
  citation,
  ended,
  excerpt,
  ruledOut,
  type Source,
  synthesize,
} from "../knowledge/synthesis.js";
import { timeline } from "../knowledge/timeline.js";
import { callScope } from "../provenance/scope.js";
import type { Caller } from "../types.js";
import { resolveProject } from "./projects.js";

export const knowledgeInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project ID or name. Omit for personal knowledge."),
  section: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Section ID including its descendants, or unfiled. Omit for the entire project."),
  linkSources: z
    .array(z.string().min(1))
    .max(10000)
    .optional()
    .describe(
      "Limit suggested links to pairs involving at least one of these memories in this section.",
    ),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Focus the cited digest on a subject or phrase, including unfiled sources within this scope. Other lists stay section-wide.",
    ),
  statementOffset: z
    .int()
    .nonnegative()
    .default(0)
    .describe("Next offset into each facet of the digest."),
  briefOffset: z
    .int()
    .nonnegative()
    .default(0)
    .describe("Next offset into recurring subject summaries."),
  timelineLimit: z
    .int()
    .min(1)
    .max(200)
    .default(12)
    .describe("How many of the newest timeline entries to return."),
  offset: z
    .int()
    .nonnegative()
    .default(0)
    .describe("Offset into each of the records, review, connections and history lists."),
  limit: z.int().min(1).max(100).default(20).describe("Page size for each list."),
});
type Input = z.input<typeof knowledgeInput>;
function page<T>(items: T[], offset: number, limit: number) {
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}
type History = {
  id: string;
  title: string;
  version: number;
  at: string;
  actor: string;
  reason: string | null;
  change: string;
  prior: string | null;
  archived: number;
};
function relatedSections(
  selected: Source[],
  related: Connection[],
  all: Map<string, Source>,
  included: Set<string>,
  includeListings = true,
) {
  const sections = new Map<string, Set<string>>();
  const ids = new Set(selected.map((m) => m.id));
  const add = (m: Source, source: string) => {
    for (const id of [m.home, ...m.also]) {
      if (!id || included.has(id)) continue;
      let matches = sections.get(id);
      if (!matches) {
        matches = new Set();
        sections.set(id, matches);
      }
      matches.add(source);
    }
  };
  if (includeListings) for (const m of selected) add(m, m.id);
  for (const edge of related) {
    if (edge.target.type !== "memory") continue;
    const from = all.get(edge.source.id),
      to = all.get(edge.target.id);
    if (!from || !to) continue;
    if (ids.has(from.id)) add(to, from.id);
    if (ids.has(to.id)) add(from, to.id);
  }
  return [...sections]
    .map(([id, matches]) => ({ id, count: matches.size, via: [...matches].slice(0, 5) }))
    .sort((a, b) => b.count - a.count);
}

// A read-through projection, never a competing document. All sections, citations, versions
// and review signals come from one SQLite snapshot, even during concurrent agent edits.
export function knowledge(store: Store, caller: Caller, raw: Input) {
  const input = knowledgeInput.parse(raw);
  const { db } = store;
  return db.transaction(() => {
    const project = input.project ? resolveProject(store, input.project) : null;
    const scope = project?.id ?? null;
    const readWork = caller === "user" || !!callScope().handoffAccess?.(scope);
    const structure = topicRows(db, scope);
    const { topics, refs } = structure;
    const tree = new Map(
      topics.map((t) => [
        t.id,
        { id: t.id, name: t.name, parentId: t.parentId ?? null, aliases: t.aliases, count: 0 },
      ]),
    );
    const section = input.section;
    if (section && section !== "unfiled" && !tree.has(section))
      throw new KeplerError("not_found", "Choose an existing section in this project.");
    const hierarchy = topicTree(topics);
    const paths = new Map(topics.map((t) => [t.id, new Set([t.id, ...hierarchy.ancestors(t.id)])]));
    const included = new Set(
      [...paths].filter(([, path]) => !section || path.has(section)).map(([id]) => id),
    );
    const saved = loadSources(db, scope);
    const byId = new Map(saved.map((m) => [m.id, m]));
    for (const { memoryId, topicId } of refs) byId.get(memoryId)?.also.push(topicId);
    const rows = saved.filter((m) => !ended(m));
    const all = new Map(rows.map((m) => [m.id, m]));
    let unfiled = 0;
    const filed = saved.filter((m) => {
      const trail = new Set<string>();
      for (const id of [m.home, ...m.also])
        if (id) for (const parent of paths.get(id) ?? []) trail.add(parent);
      if (!m.archived) {
        if (!m.home) unfiled++;
        for (const id of trail) {
          const node = tree.get(id);
          if (node) node.count++;
        }
      }
      return !section || (section === "unfiled" ? !m.home : trail.has(section));
    });
    const selected = filed.filter((m) => !ended(m));
    // A failed approach has its own statement; subjects and the timeline tell what the project did.
    const facts = (list: Source[]) => list.filter((m) => m.failedWhy === null);
    const ids = new Set(selected.map((m) => m.id));
    const explicit = evidence(db, scope, all, readWork);
    const { items: leads, scan } = mentions(db, scope, all, readWork);
    const local = (e: Connection) =>
      ids.has(e.source.id) || (e.target.type === "memory" && ids.has(e.target.id));
    const groups = subjects(facts(rows), project);
    const relevant = section ? subjects(facts(selected), project) : groups;
    const focus = input.linkSources ? new Set(input.linkSources.filter((id) => ids.has(id))) : null;
    const linkSuggestions = [
      ...explicit.filter((e) => e.relation === "shared_evidence"),
      ...suggestLinks(groups, rows, topics, explicit),
    ].filter((e) => local(e) && (!focus || focus.has(e.source.id) || focus.has(e.target.id)));
    const connections = [
      ...explicit.filter(local).sort((a, b) => Number(!!b.review) - Number(!!a.review)),
      ...leads.filter(local),
    ];
    const disputes = connections.filter((e) => e.reviewId);
    const digest = synthesize(selected, connections, input.subject, input.statementOffset);
    const records = selected
      .map((m) => ({
        ...citation(m),
        status: m.status,
        reason: m.reason,
        home: m.home,
        also: m.also,
        ...(m.failedWhy === null ? {} : { failedWhy: m.failedWhy }),
      }))
      .sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived"));
    const review = records.filter((m) => m.status === "conflicting" || m.status === "review");
    // What the user can answer comes first, so items that need more work never hide it.
    const impacts = connections
      .filter((e) => e.review)
      .sort((a, b) => Number(!!b.confirm) - Number(!!a.confirm));
    // Only the user can answer "Still true", so an agent is not offered the stamp for it.
    if (caller !== "user") for (const e of [...explicit, ...leads]) delete e.confirm;
    const events = db
      .prepare(`select v.memory_id id,v.title,v.version,v.created_at at,v.changed_by actor,v.reason,v.change,v.archived,
     case when v.change='evolution' then substr(p.body,1,280) end prior
     from memory_version v left join memory_version p on p.memory_id=v.memory_id and p.version=v.version-1 and p.project_id is v.project_id
     where v.memory_id in (select value from json_each(?)) and v.project_id is ? and v.version>1
     order by v.rowid desc limit ? offset ?`)
      .all(JSON.stringify([...ids]), scope, input.limit + 1, input.offset) as History[];
    return {
      projectId: scope,
      structure: topicSignature(structure),
      archived: project?.archived ?? false,
      section: section ?? null,
      sections: [...tree.values()],
      unfiled,
      current: records.filter((r) => r.status === "current").length,
      active: records.filter((r) => r.status !== "archived").length,
      lastChanged: selected.reduce<string | null>(
        (at, m) => (m.status === "current" && m.revisedAt > (at ?? "") ? m.revisedAt : at),
        null,
      ),
      timeline: timeline(db, scope, facts(selected), connections, input.timelineLimit),
      facets: digest,
      subject: input.subject ?? null,
      briefs: briefs(relevant, input.briefOffset, 6),
      related: relatedSections(
        selected,
        connections.filter((e) => e.relation !== "possible_impact"),
        all,
        included,
      ),
      suggestedSections: relatedSections(
        selected,
        linkSuggestions.filter((e) => e.relation === "suggested"),
        all,
        included,
        false,
      ),
      suggestions: discover(
        db,
        scope,
        relevant,
        selected,
        topics,
        caller === "user" ? undefined : input,
      ),
      scan,
      linkSuggestions: page(linkSuggestions, input.offset, input.limit),
      disputes: page(disputes, input.offset, input.limit),
      review: page(review, input.offset, input.limit),
      impacts: page(impacts, input.offset, input.limit),
      records: page(records, input.offset, input.limit),
      previous: page(
        selected
          .filter((m) => m.status === "superseded")
          .map((m) => ({
            ...citation(m),
            text: excerpt(m.failedWhy === null ? m.body : ruledOut(m)),
          })),
        input.offset,
        input.limit,
      ),
      connections: page(connections, input.offset, input.limit),
      history: {
        items: events.slice(0, input.limit),
        nextOffset: events.length > input.limit ? input.offset + input.limit : null,
      },
      // Only the desktop needs the complete set of membership ids for its local records filter.
      // Failed approaches that no longer apply stay in it: that list is where one is restored.
      membership:
        caller === "user"
          ? [...selected, ...filed.filter(ended)].map(({ id, home, also, status }) => ({
              id,
              home,
              also,
              status,
            }))
          : undefined,
    };
  })();
}
