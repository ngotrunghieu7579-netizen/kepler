import type { Db } from "../db/connection.js";
import { MAX_TOPIC_DEPTH, topicTree } from "../db/topic-tree.js";
import { newTopicPlacement, type Topic, topicKey } from "../db/topics.js";
import type { Project } from "../types.js";
import type { Connection } from "./evidence.js";
import { citation, facet, passage, type Source, terms } from "./synthesis.js";

type Subject = { name: string; items: Source[]; titles: number; technical: boolean };
function ignoredNames(project: Project | null, rows: Source[]) {
  const words = new Set(
    "github prs pull request repo branch feat private www https cli home beta setup ids url http".split(
      " ",
    ),
  );
  const ignore = (s: string) => {
    for (const t of terms(s)) words.add(topicKey(t));
  };
  if (project) {
    ignore(project.name);
    ignore(project.slug);
    // A project may still use the former name in older titles and operational identifiers.
    const first = project.description.match(
      /^([\p{L}\d.-]+)\s+\((?:formerly|called|previously)\b/iu,
    );
    if (first?.[1]) ignore(first[1]);
    for (const m of rows) {
      if (m.status !== "current") continue;
      const renamed = m.title.match(
        /\b(?:app|product|project|repo(?:sitory)?) (?:was )?renamed from ([\w.-]+) to ([\w.-]+)/i,
      );
      if (
        renamed?.[1] &&
        renamed[2] &&
        (words.has(topicKey(renamed[1])) || words.has(topicKey(renamed[2])))
      ) {
        ignore(renamed[1]);
        ignore(renamed[2]);
      }
    }
  }
  return words;
}
const isTech = (w: string) => /[A-Z].*[A-Z]|[a-z][A-Z]|\w+[-_]\w+/.test(w);
const importance = (g: Subject) =>
  (g.name.includes(" ") ? 6 : 0) +
  (g.technical ? 2 : 0) +
  Math.log2(g.items.length) +
  Math.min(3, g.titles / 2);
const technicalName = (s: string) => /[A-Z]{2,}[a-z]/.test(s) && !/[\d_ -]/.test(s);
const readingScore = (g: Subject) =>
  importance(g) +
  (technicalName(g.name) ? 12 : 0) +
  (g.items.some((m) => m.kind === "decision") && g.items.some((m) => m.kind === "fact") ? 3 : 0) +
  (g.items.some((m) => m.pinned) ? 2 : 0);
export function subjects(rows: Source[], project: Project | null) {
  const ignored = ignoredNames(project, rows);
  const groups = new Map<string, Subject>();
  let total = 0;
  for (const m of rows) {
    if (m.status !== "current") continue;
    total++;
    const add = (name: string, title: boolean) => {
      if (name.length > 60) return;
      const key = topicKey(name);
      if (ignored.has(key) || /^(?:[\w]+-)?(?:beta|alpha|rc)[-\d]*$/i.test(name)) return;
      let group = groups.get(key);
      if (!group) {
        group = { name, items: [], titles: 0, technical: isTech(name) };
        groups.set(key, group);
      }
      if (group.items.at(-1) === m) return;
      group.items.push(m);
      if (title) group.titles++;
    };
    const tokens = terms(m.title);
    for (const [i, w] of tokens.entries()) {
      if (ignored.has(topicKey(w))) continue;
      if (w.length >= 5 || isTech(w)) add(w, true);
      const next = tokens[i + 1];
      if (next && !ignored.has(topicKey(next)) && m.title.includes(`${w} ${next}`))
        add(`${w} ${next}`, true);
    }
    for (const w of terms(m.body)) if (isTech(w)) add(w, false);
  }
  // Count complete phrases from titles wherever they recur. A phrase may have only
  // one heading and still be the subject of many independent decisions.
  const phrases = new Map<string, Set<Source>>();
  for (const [key, g] of groups) {
    if (!g.name.includes(" ")) continue;
    g.technical = false;
    phrases.set(key, new Set(g.items));
  }
  for (const m of rows) {
    if (m.status !== "current") continue;
    for (const match of m.body.matchAll(
      /([\p{L}][\p{L}\d+#_-]{2,39}) (?=([\p{L}][\p{L}\d+#_-]{2,39}))/gu,
    )) {
      const key = topicKey(`${match[1]} ${match[2]}`);
      const members = phrases.get(key);
      if (!members || members.has(m)) continue;
      groups.get(key)?.items.push(m);
      members.add(m);
    }
  }
  return [...groups.values()]
    .filter(
      (g) =>
        g.items.length >= 2 &&
        (g.name.includes(" ") || g.technical || g.titles >= 2) &&
        (total < 20 || g.technical || g.items.length <= Math.max(8, total * 0.32)),
    )
    .sort((a, b) => importance(b) - importance(a) || a.name.localeCompare(b.name));
}

// A short reading path for each subject. Tie adjacent reasons to the claim that supplied
// them and keep the citations separate. Sharing a subject never implies agreement.
export function briefs(groups: Subject[], offset: number, limit: number) {
  const used = new Set<string>();
  const sorted = groups
    .map((g) => ({ g, score: readingScore(g) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.g);
  const distinct = sorted.filter((g) => {
    if (!technicalName(g.name) && g.items.every((m) => used.has(m.id))) return false;
    for (const m of g.items) used.add(m.id);
    return true;
  });
  const items = distinct.slice(offset, offset + limit).map((g) => {
    const candidates = g.items
      .map((m) => {
        const key = g.name.toLowerCase();
        const body = m.body.replace(/\s+/g, " ").trim();
        const at = body.toLowerCase().indexOf(key);
        const start =
          at < 0 ? 0 : Math.max(body.lastIndexOf(". ", at), body.lastIndexOf("? ", at)) + 1;
        const sentence = body.slice(start).trim();
        const reason =
          /\b(?:because|to avoid|so that|instead of|reason|ensures|in order to|due to)\b/i.test(
            sentence.slice(0, 320),
          );
        const text = passage(
          sentence.split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u, 2).join(" "),
          at - start,
          320,
        );
        const type = facet(text, m.kind);
        const score =
          m.pinned * 4 +
          (reason ? 4 : 0) +
          (at >= 0 ? 2 : 0) +
          (m.title.toLowerCase().includes(key) ? 3 : 0);
        return { text, type, source: citation(m), score };
      })
      .sort((a, b) => b.score - a.score);
    const usedTypes = new Set<string>(),
      seen = new Set<string>();
    const statements = [];
    for (const distinctType of [true, false]) {
      for (const c of candidates) {
        if (statements.length >= 3) break;
        if (seen.has(c.text) || (distinctType && usedTypes.has(c.type))) continue;
        seen.add(c.text);
        usedTypes.add(c.type);
        statements.push({ type: c.type, text: c.text, source: c.source });
      }
    }
    return { name: g.name, count: g.items.length, statements };
  });
  return {
    items,
    total: distinct.length,
    nextOffset: offset + limit < distinct.length ? offset + limit : null,
  };
}

export function discover(
  db: Db,
  scope: string | null,
  groups: Subject[],
  sources: Source[],
  topics: Topic[],
  page?: { offset: number; limit: number },
) {
  const hierarchy = topicTree(topics);
  const taken = new Set(topics.flatMap((t) => [t.name, ...t.aliases]).map(topicKey));
  // A common stem of several existing sections is too broad for a further sibling.
  const named = new Map<string, number>();
  for (const t of topics) {
    for (const word of new Set(terms(t.name).map((w) => topicKey(w).replace(/s$/, "")))) {
      named.set(word, (named.get(word) ?? 0) + 1);
    }
  }
  const size = new Map<string | null, number>();
  for (const m of sources)
    if (m.status === "current") size.set(m.home, (size.get(m.home) ?? 0) + 1);
  const existing = newTopicPlacement(db, scope, topics);
  const seen = new Set<string>();
  const offers = [];
  for (const group of groups) {
    if (offers.length >= 6) break;
    const key = topicKey(group.name);
    if (taken.has(key) || (named.get(key.replace(/s$/, "")) ?? 0) > 1 || group.items.length < 3)
      continue;
    const homes = new Map<string | null, Source[]>();
    for (const m of group.items) {
      const list = homes.get(m.home) ?? [];
      list.push(m);
      homes.set(m.home, list);
    }
    for (const [parentId, items] of [...homes].sort((a, b) => b[1].length - a[1].length)) {
      if (
        items.length < 3 ||
        (parentId &&
          (items.length === size.get(parentId) || hierarchy.depth(parentId) >= MAX_TOPIC_DEPTH))
      )
        continue;
      const eligible = items.filter((m) => !existing(m.id, m.home ?? undefined, parentId));
      if (eligible.filter((m) => !seen.has(m.id)).length < 3) continue;
      for (const m of eligible) seen.add(m.id);
      offers.push({ name: group.name, parentId, items: eligible });
      break;
    }
  }
  const names = new Map<string, string[]>();
  for (const offer of offers)
    for (const m of offer.items) {
      const list = names.get(m.id) ?? [];
      list.push(offer.name);
      names.set(m.id, list);
    }
  return offers.map(({ name, parentId, items }) => {
    const end = page ? page.offset + page.limit : items.length;
    return {
      name,
      parentId,
      count: items.length,
      overlap: items.filter((m) => (names.get(m.id)?.length ?? 0) > 1).length,
      nextOffset: end < items.length ? end : null,
      sources: items.slice(page?.offset ?? 0, end).map((m) => ({
        ...citation(m),
        alsoSuggested: names.get(m.id)?.filter((n) => n !== name) ?? [],
      })),
    };
  });
}

// A preview is an invitation to inspect both ends. Never add a guessed dependency to the graph.
export function suggestLinks(
  groups: Subject[],
  rows: Source[],
  topics: Topic[],
  edges: Connection[],
) {
  const result: Connection[] = [];
  const pair = (a: string, b: string) => JSON.stringify([a, b].sort());
  const seen = new Set(
    edges.filter((e) => e.target.type === "memory").map((e) => pair(e.source.id, e.target.id)),
  );
  const propose = (a: Source, b: Source, why: string) => {
    const key = pair(a.id, b.id);
    if (a === b || seen.has(key)) return;
    seen.add(key);
    result.push({
      source: citation(a),
      target: { ...citation(b), type: "memory" },
      relation: "suggested",
      via: why,
      review: null,
    });
  };
  // Connect section names only when the shared subject is also in both source titles.
  const stem = (s: string) => s.toLowerCase().replace(/s$/, "");
  const peers = new Map<string, Source>();
  const names = new Map(topics.map((t) => [t.id, terms(t.name)]));
  for (const m of rows) {
    if (!m.home || m.status !== "current") continue;
    const words = new Set(terms(m.title).map(stem));
    for (const word of names.get(m.home) ?? []) {
      const key = stem(word);
      if (key.length < 4 || !words.has(key)) continue;
      const peer = peers.get(key);
      if (!peer) peers.set(key, m);
      else if (peer.home !== m.home)
        propose(m, peer, `Both section names and memory titles mention “${word}”.`);
    }
  }
  for (const g of groups) {
    if (!g.name.includes(" ") && (!g.technical || g.name.length < 4)) continue;
    const title = g.name.toLowerCase();
    const matches = g.items.filter((m) => m.title.toLowerCase().includes(title));
    if (matches.length < 2 || matches.length > 12) continue;
    const first = matches[0];
    if (!first) continue;
    for (const m of matches.slice(1)) propose(m, first, `Both titles mention “${g.name}”.`);
  }
  return result;
}
