// Before a summary's memories are saved: which of them does Memento already know? Only with AI
// upkeep on. Never fails or delays the summary: any trouble means "not compared".

import type { Ask } from "../ai/types.js";
import { candidates, recordJudgements } from "../contradictions/candidates.js";
import { comparisonGuard } from "../contradictions/guard.js";
import { type Judgement, judge } from "../contradictions/judge.js";
import { type Store, writeTx } from "../db/open.js";
import { eligible, revision, upkeepOn } from "../db/reviews.js";
import { embed, embedderAvailable } from "../embed/model.js";
import { embedPassages, passageMode } from "../embed/passages.js";
import { autoMaintain } from "../maintenance/library.js";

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
  current(id: string, index: number, projectId: string | null): boolean;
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
  active?: () => boolean,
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
    const queries: Buffer[][] = [];
    if (passageMode("maintenance") !== "off") {
      for (const claim of claims) {
        try {
          const parts = await embedPassages(store.dataDir, claim.body);
          queries.push(parts.map((p) => p.vector));
        } catch {
          queries.push([]);
        }
      }
    }
    const groups = claims.flatMap((c, i) => {
      const vector = vectors[i];
      const found = vector
        ? comparer.candidates(store.db, c, vector, false, {
            dataDir: store.dataDir,
            queries: queries[i],
          })
        : [];
      if (!found.length) return [];
      for (const n of found) {
        // The request sends only the first copy of a shared neighbour.
        if (!versions.has(n.id)) versions.set(n.id, n.version);
        similarity.set(pairKey(tempId(i), n.id), n.similarity);
      }
      const claim = { id: tempId(i), title: c.title, body: c.body, kind: c.kind, createdAt };
      return [{ claim, neighbours: found }];
    });
    if (!groups.length) return null;
    const guard = comparisonGuard(store, ask, versions, active);
    const index = new Map(claims.map((_, i) => [tempId(i), i]));
    const same = new Map<number, string>();
    const different = new Map<number, Set<string>>();
    const answer = await comparer.judge(store, guard.ask, groups, "memories", (claim, other) => {
      const i = index.get(claim);
      if (i !== undefined) different.set(i, (different.get(i) ?? new Set()).add(other));
    });
    if (!guard.current() || (answer.kind !== "ok" && !different.size)) return null;
    const result = answer.kind === "ok" ? answer : { judgements: [], complete: false };
    for (const j of result.judgements) {
      const i = index.get(j.claim);
      if (i === undefined) continue;
      // A shared fact is not enough to discard the rest of an incoming memory.
      // Keep paraphrases for a review unless the whole record is identical.
      const source = claims[i];
      const neighbour = groups
        .find((g) => g.claim.id === j.claim)
        ?.neighbours.find((n) => n.id === j.other);
      if (
        j.verdict === "same" &&
        source &&
        neighbour &&
        source.title === neighbour.title &&
        source.body === neighbour.body &&
        source.kind === neighbour.kind
      )
        same.set(i, j.other);
      else different.set(i, (different.get(i) ?? new Set()).add(j.other));
    }
    const currentRevision = store.db
      .prepare(`select ${revision("m")} from memory m where m.id=? and ${eligible("m")}`)
      .pluck();
    return {
      current(id, index, projectId) {
        return (
          versions.has(id) &&
          claims[index]?.projectId === projectId &&
          currentRevision.get(id) === versions.get(id)
        );
      },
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
            if (!guard.current()) return;
            // Bind a proposal to the exact fact that was sent, never to an edit
            // made while another claim in this summary was being saved.
            const inserted = store.db.prepare(
              `select 1 from memory m where m.id=? and m.title=? and m.body=? and m.kind=? and m.project_id is ? and ${revision("m")}=1`,
            );
            for (const [index, id] of saved) {
              const claim = claims[index];
              if (claim && inserted.get(id, claim.title, claim.body, claim.kind, claim.projectId))
                versions.set(id, 1);
            }
            const created = comparer.recordJudgements(
              store.db,
              judgements,
              versions,
              (a, b) => realSimilarity.get(pairKey(a, b)) ?? 0,
            );
            if (result.complete) autoMaintain(store, created, guard.grant);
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
