import type { Star, Topic } from "./galaxy/dynamics";

export function indexKnowledge(stars: Star[], links: [string, string][] = []) {
  const byId = new Map<string, { id: string; title: string; star: Star; topic?: Topic }>();
  for (const star of stars) {
    for (const row of star.free) byId.set(row.id, { id: row.id, title: row.title, star });
    for (const topic of star.topics)
      for (const row of topic.list) byId.set(row.id, { id: row.id, title: row.title, star, topic });
  }
  const neighbors = new Map<string, Set<string>>();
  function add(a: string, b: string) {
    const ids = neighbors.get(a) ?? new Set<string>();
    ids.add(b);
    neighbors.set(a, ids);
  }
  const pairs = links.flatMap(([a, b]) => {
    const from = byId.get(a),
      to = byId.get(b);
    if (!from || !to || a === b || neighbors.get(a)?.has(b)) return [];
    add(a, b);
    add(b, a);
    return [{ from, to }];
  });
  return { byId, neighbors, pairs };
}
export type Knowledge = ReturnType<typeof indexKnowledge>;
