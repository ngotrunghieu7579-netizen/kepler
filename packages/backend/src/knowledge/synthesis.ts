import type { MemoryKind } from "../types.js";
import type { Connection } from "./evidence.js";

export type Validity = "current" | "conflicting" | "superseded" | "review" | "archived";
export type Source = {
  id: string;
  title: string;
  kind: MemoryKind;
  body: string;
  pinned: number;
  archived: number;
  updatedAt: string;
  version: number;
  /** The newest version that changed what it says. Pinning writes a version too, but not this. */
  revised: number;
  revisedAt: string;
  home: string | null;
  also: string[];
  status: Validity;
  reason: string | null;
  /** Set on a failed approach: it is shown as ruled out, never as what the project does. */
  failedWhy: string | null;
};
/** A failed approach that no longer applies. It is nobody's source, and nothing rests on it. */
export const ended = (m: Source) => m.archived === 1 && m.failedWhy !== null;
/** How a page words a failed approach, so it can't be read as advice. */
export const ruledOut = (m: Source) =>
  `Ruled out: ${m.title.replace(/[.!]+$/, "")}. Why it failed: ${m.failedWhy}`;
export function citation({ id, title, version }: Source) {
  return { id, title, version };
}
export type Citation = ReturnType<typeof citation>;

// Facets describe how to read a claim. They are independent of project categories and
// can be rendered as prose, a table or a timeline without parsing generated markdown.
const facets = [
  "implementation",
  "decisions",
  "constraints",
  "limitations",
  "questions",
  "changes",
] as const;
type Facet = (typeof facets)[number];
export function facet(text: string, kind: MemoryKind): Facet {
  if (/\?$|\b(?:unresolved|open question|undecided|tbd|to decide|unknown whether)\b/i.test(text))
    return "questions";
  if (
    /\b(?:limitation|currently lacks|does not yet|not yet|unsupported|cannot|known issue|fails? to|blocked|bug|missing)\b/i.test(
      text,
    )
  )
    return "limitations";
  if (
    /\b(?:must|required?|requires|only if|depends on|limited to|never|avoid|do not|at most|constraint)\b/i.test(
      text,
    )
  )
    return "constraints";
  if (
    kind === "decision" ||
    kind === "preference" ||
    /\b(?:decided|chose|chosen|because|instead of|in order to)\b/i.test(text)
  )
    return "decisions";
  if (
    kind === "event" ||
    /\b(?:used to|previously|migrated|switched from|replaced|formerly)\b/i.test(text)
  )
    return "changes";
  return "implementation";
}
export function excerpt(s: string, max = 300) {
  const text = s.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}
// Preserve the matching passage, even late in a long paragraph.
export function passage(text: string, position: number, max = 360) {
  if (position < max - 100) return excerpt(text, max);
  const start = Math.max(0, text.lastIndexOf(" ", position - 90));
  return `…${excerpt(text.slice(start > position - 180 ? start : position - 90), max - 1)}`;
}
/** The part of a text that differs from another wording of it. */
export function difference(text: string, other: string, max: number) {
  const [a, b] = [text, other].map((s) => s.replace(/\s+/g, " ").trim()) as [string, string];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return passage(a, i, max);
}
/** The lines and sentences of a memory, in order. */
export function sentences(body: string) {
  return body.trim().split(/\r?\n+|(?<=[.!?])\s+(?=[\p{Lu}\d])/u);
}
type Statement = { text: string; sources: Citation[]; support: number; context?: Connection[] };
type Candidate = Statement & { score: number; home: string | null };

// Extract complete statements, retaining qualification and adjacent rationale. Repeated
// statements share one citation group. Exact matching preserves numbers, case and negation.
export function synthesize(sources: Source[], connections: Connection[], subject = "", offset = 0) {
  // Give decisions their supporting evidence and dependencies, including sources in
  // adjacent sections. Keep exact edge direction; suggestions never become support.
  const context = new Map<string, Connection[]>();
  const cited = new Map<string, number>();
  for (const edge of connections) {
    if (
      edge.review ||
      edge.target.failedWhy ||
      !["derived_from", "depends_on", "supports", "supersedes"].includes(edge.relation)
    )
      continue;
    const id = edge.source.id;
    const list = context.get(id) ?? [];
    if (list.length < 3) list.push(edge);
    context.set(id, list);
    if (edge.relation !== "supersedes" && edge.target.type === "memory")
      cited.set(edge.target.id, (cited.get(edge.target.id) ?? 0) + 1);
  }
  const groups = new Map<Facet, Map<string, Candidate>>();
  const needle = subject.toLowerCase();
  for (const m of sources) {
    if (m.status !== "current") continue;
    const inTitle = needle && m.title.toLowerCase().includes(needle);
    if (m.failedWhy !== null) {
      // One statement that says it failed. Its body would read as what the project does.
      if (needle && !`${m.title}\n${m.body}\n${m.failedWhy}`.toLowerCase().includes(needle))
        continue;
      const group = groups.get("limitations") ?? new Map<string, Candidate>();
      groups.set("limitations", group);
      group.set(m.id, {
        text: excerpt(ruledOut(m), 360),
        sources: [citation(m)],
        support: 1,
        home: m.home,
        score: (inTitle ? 5 : 0) + m.pinned * 4 + 2,
      });
      continue;
    }
    if (needle && !inTitle && !m.body.toLowerCase().includes(needle)) continue;
    const seen = new Set<string>();
    const parts = sentences(m.body);
    for (let i = 0; i < parts.length; i++) {
      let text = (parts[i] ?? "").replace(/^[-*#>]+\s+/, "").trim();
      if (!text) continue;
      const first = i === 0;
      const next = parts[i + 1]?.trim();
      if (
        next &&
        (/^(?:this (?:allows|avoids|prevents|keeps|ensures|means)|because|so that|however|except|otherwise|reason\b|instead\b|but\b)/i.test(
          next,
        ) ||
          text.endsWith(":") ||
          (text.length + next.length < 280 && facet(text, m.kind) === facet(next, m.kind)))
      ) {
        text += ` ${next}`;
        i++;
      }
      const key = text.replace(/\s+/g, " ");
      if (seen.has(key)) continue;
      seen.add(key);
      const position = needle ? key.toLowerCase().indexOf(needle) : -1;
      const rationale =
        /\b(?:because|so that|in order to|reason|avoids?|instead of|chosen|due to)\b/i.test(key);
      if (needle && position < 0 && !inTitle) continue;
      const type = facet(text, m.kind);
      let group = groups.get(type);
      if (!group) {
        group = new Map();
        groups.set(type, group);
      }
      const prior = group.get(key);
      if (prior) {
        prior.support++;
        if (prior.sources.length < 5) prior.sources.push(citation(m));
        continue;
      }
      group.set(key, {
        text: passage(key, position),
        sources: [citation(m)],
        support: 1,
        home: m.home,
        score:
          (inTitle ? 5 : 0) +
          (position >= 0 ? 9 : 0) +
          (rationale ? 3 : 0) +
          (/^(?:it|that|they|this|these|those|he|she)\b/i.test(key) ? -2 : 0) +
          m.pinned * 4 +
          Math.min(3, cited.get(m.id) ?? 0) +
          (context.has(m.id) ? 1 : 0) +
          (first ? 2 : 0) +
          (m.kind === "fact" || m.kind === "decision" ? 1 : 0),
      });
    }
  }
  // Prefer distinct subjects and distinct sources over several lines from one long record.
  return facets.flatMap((type) => {
    const group = groups.get(type);
    if (!group) return [];
    const ranked = [...group.values()].sort(
      (a, b) => b.score + Math.min(4, b.support) - a.score - Math.min(4, a.support),
    );
    const used = new Set<string>(),
      homes = new Set<string | null>();
    const statements: Statement[] = [];
    const picked = new Set<Candidate>();
    for (let pass = 0; pass < 3; pass++)
      for (const item of ranked) {
        if (statements.length >= (subject ? 8 : 5)) break;
        const id = item.sources[0]?.id;
        if (!id) continue;
        if ((pass === 0 && homes.has(item.home)) || (pass < 2 && used.has(id)) || picked.has(item))
          continue;
        used.add(id);
        homes.add(item.home);
        picked.add(item);
        if (picked.size <= offset) continue;
        const evidence = item.sources.flatMap((s) => context.get(s.id) ?? []).slice(0, 3);
        statements.push({
          text: item.text,
          support: item.support,
          sources: item.sources,
          ...(evidence.length ? { context: evidence } : {}),
        });
      }
    return [
      {
        type,
        statements,
        total: group.size,
        nextOffset: offset + statements.length < group.size ? offset + statements.length : null,
      },
    ];
  });
}

const common = new Set(
  "about across actual added after again all allow allows also always and any app are before being between both build built but called can change changes check client could create current currently data decision default desktop did disable does done each enable every existing files first fixed fixes folder for from get has have her here him how install installed into issue its just keep later like links local make may memory mode more most must need needed needs never new not now once only open other over per project public read record release request requests same save saved setup should show showed shows some support system test tests than that the their then there these they this through triggered under until update updated usage use used user users uses using version wait want wants was what when where which who why will with within without work would your".split(
    " ",
  ),
);
export function terms(text: string) {
  return (text.match(/[\p{L}][\p{L}\d+#_-]{2,39}/gu) ?? []).filter(
    (s) => !common.has(s.toLowerCase()),
  );
}
