// Rank merging and boosts for search. Plain functions, no database.

/** Reciprocal rank fusion over ranked lists of keys. Rank starts at 1. */
export function rrf(lists: string[][], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((key, i) => {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + i + 1));
    });
  }
  return scores;
}

export interface BoostInput {
  pinned: boolean;
  inProject: boolean;
  updatedAt: string;
}

/** score x (1 + 0.25 pinned + 0.25 inProject + 0.25 x 0.5^(ageDays/30)). */
export function boost(score: number, b: BoostInput, now: Date): number {
  const ageDays = Math.max(0, (now.getTime() - new Date(b.updatedAt).getTime()) / 86_400_000);
  const recency = 0.25 * 0.5 ** (ageDays / 30);
  return score * (1 + (b.pinned ? 0.25 : 0) + (b.inProject ? 0.25 : 0) + recency);
}
