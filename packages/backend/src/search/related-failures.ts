// The failed approaches worth seeing before starting on a piece of work (issue #60). Only live ones
// of exactly one scope are searched, so other memories can't crowd them out. KNN and keyword search
// always answer something, so each has a bar here: an unrelated failure is worse than none.
import { failedApproaches } from "../db/failures.js";
import type { Store } from "../db/open.js";
import { terms } from "../knowledge/synthesis.js";
import type { FailedApproach } from "../types.js";
import { ftsMemories, type MemoryCandidate, type SearchFilter } from "./fts.js";
import { embedQuery } from "./query-vector.js";
import { rrf } from "./rank.js";
import { vectorMemories } from "./vector.js";

export type RelatedFailure = Pick<FailedApproach, "why" | "decisions"> & {
  id: string;
  title: string;
};

/** A later search can find the rest: this is a warning, not a list. */
const MAX_RELATED = 3;
/** The start of a long objective says what the work is; its details would match anything. */
const MAX_TEXT = 600;
/** One shared word is chance ("export"); two name the same thing ("nightly export"). */
const MIN_SHARED_WORDS = 2;
/**
 * Whole texts are compared, not a short query. Measured with the real model on 10 pieces of work
 * and 13 failures: related pairs 0.32 to 0.61 (half of them above this), unrelated ones up to 0.44.
 */
const MIN_RELATED_SIMILARITY = 0.45;
/** Words that say something is being done, not what. */
const ACTIONS = new Set(
  "add approach attempt error failed failure fix implement improve make move remove repair replace tried try write".split(
    " ",
  ),
);

const words = (text: string): Set<string> =>
  new Set(
    terms(text.normalize("NFC"))
      .map((w) => w.toLowerCase().replace(/s$/, ""))
      .filter((w) => !ACTIONS.has(w)),
  );

export async function relatedFailures(
  store: Store,
  projectId: string | null,
  work: { title: string; objective?: string },
): Promise<RelatedFailure[]> {
  const { db } = store;
  const filter: SearchFilter = { includeArchived: false, failedIn: projectId };
  const text = `${work.title}\n${work.objective ?? ""}`.slice(0, MAX_TEXT);

  const wanted = words(text);
  // Every handoff and memory of a project may name it, so its name says nothing here.
  const project = db.prepare("select name from project where id = ?").pluck().get(projectId);
  for (const w of words(String(project ?? ""))) wanted.delete(w);
  const shared = (m: MemoryCandidate) => [...words(m.title)].filter((w) => wanted.has(w)).length;
  const match = [...wanted].map((w) => `"${w}"*`).join(" OR ");
  const byWord = match
    ? ftsMemories(db, `title : (${match})`, filter)
        .filter((m) => shared(m) >= MIN_SHARED_WORDS)
        .sort((a, b) => shared(b) - shared(a))
    : [];

  const vector = await embedQuery(store, text, "always");
  const byMeaning = vector
    ? vectorMemories(db, vector, filter, undefined, MIN_RELATED_SIMILARITY)
    : [];

  const titles = new Map([...byWord, ...byMeaning].map((m) => [m.id, m.title]));
  const ids = [...rrf([byWord.map((m) => m.id), byMeaning.map((m) => m.id)])]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_RELATED)
    .map(([id]) => id);
  const details = failedApproaches(db, ids, { projectId });
  return ids.flatMap((id) => {
    const failure = details.get(id);
    return failure
      ? [{ id, title: titles.get(id) as string, why: failure.why, decisions: failure.decisions }]
      : [];
  });
}
