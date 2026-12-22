// Before a summary's memories are saved: which of them does Memento already know? Only with AI
// upkeep on. Never fails or delays the summary: any trouble means "not compared".
import type { Ask } from "../ai/types.js";
import { candidates, recordJudgements } from "../contradictions/candidates.js";
import { type Judgement, judge } from "../contradictions/judge.js";
import { type Store, writeTx } from "../db/open.js";
import { revision, upkeepOn } from "../db/reviews.js";
import { embed, embedderAvailable } from "../embed/model.js";

/** The conflict parts it uses. Replaceable for tests. */
export interface Comparer {
  candidates: typeof candidates;
  judge: typeof judge;
  recordJudgements: typeof recordJudgements;
}
export const COMPARER: Comparer = { candidates, judge, recordJudgements };

export interface NewClaim {
  title: string;
  body: string;
  kind: string;
  projectId: string | null;
}

export interface Comparison {
  /** Already saved under other words, so not to be saved: index to that memory's id. */
  same: Map<number, string>;
  /** The memories claim `i` was judged against and found different. */
  different: Map<number, Set<string>>;
  /** Stores the judgements under the saved memories' real ids. `saved`: index to memory id. */
  record(saved: Map<number, string>): void;
}

const tempId = (i: number) => `new-${i + 1}`;
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export async function compare(
  store: Store,
  ask: Ask,
  claims: NewClaim[],
  comparer: Comparer = COMPARER,
): Promise<Comparison | null> {
  if (!claims.length || !upkeepOn(store.db) || !embedderAvailable(store.dataDir)) return null;
  try {
    const vectors = await embed(
      store.dataDir,
      claims.map((c) => `${c.title}\n${c.body}`), // as embedMemory builds it
      "passage",
    );
    const versions = new Map<string, number>();
    const similarity = new Map<string, number>();
    const createdAt = new Date().toISOString();
    const groups = claims.flatMap((c, i) => {
      const vector = vectors[i];
      const found = vector ? comparer.candidates(store.db, c, vector) : [];
      if (!found.length) return [];
      for (const n of found) {
        versions.set(n.id, n.version);
        similarity.set(pairKey(tempId(i), n.id), n.similarity);
      }
      const claim = { id: tempId(i), title: c.title, body: c.body, kind: c.kind, createdAt };
      return [{ claim, neighbours: found }];
    });
    if (!groups.length) return null;
    const result = await comparer.judge(store, ask, groups, "memories");
    if (result.kind !== "ok") return null;

    const index = new Map(claims.map((_, i) => [tempId(i), i]));
    const same = new Map<number, string>();
    const different = new Map<number, Set<string>>();
    for (const j of result.judgements) {
      const i = index.get(j.claim);
      if (i === undefined) continue;
      if (j.verdict === "same") same.set(i, j.other);
      else different.set(i, (different.get(i) ?? new Set()).add(j.other));
    }
    return {
      same,
      different,
      record(saved) {
        const real = new Map([...saved].map(([i, id]) => [tempId(i), id]));
        const judgements: Judgement[] = result.judgements.flatMap((j) => {
          const claim = real.get(j.claim);
          if (!claim) return []; // not saved: there is no memory to tie it to
          const newer = j.newer === j.claim ? claim : j.newer;
          return [{ ...j, claim, newer }];
        });
        if (!judgements.length) return;
        const realSimilarity = new Map<string, number>();
        for (const j of result.judgements) {
          const claim = real.get(j.claim);
          const value = similarity.get(pairKey(j.claim, j.other));
          if (claim && value !== undefined) realSimilarity.set(pairKey(claim, j.other), value);
        }
        try {
          writeTx(store, () => {
            if (!upkeepOn(store.db)) return;
            const current = store.db.prepare(
              `select ${revision("m")} from memory m where m.id = ?`,
            );
            for (const id of real.values()) {
              versions.set(id, current.pluck().get(id) as number);
            }
            comparer.recordJudgements(
              store.db,
              judgements,
              versions,
              (a, b) => realSimilarity.get(pairKey(a, b)) ?? 0,
            );
          });
        } catch {
          // The ordinary conflict job checks these memories later.
        }
      },
    };
  } catch {
    return null;
  }
}
