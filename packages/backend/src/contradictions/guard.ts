import type { Ask } from "../ai/types.js";
import { readAiChoice } from "../config.js";
import type { Store } from "../db/open.js";
import { eligible, revision, upkeepOn } from "../db/reviews.js";

/** The worker can yield between detection and verification. Don't send the
 * snapshot again after an edit, archive, provider switch or consent change. */
export function comparisonGuard(
  store: Store,
  ask: Ask,
  versions: Map<string, number>,
  active: () => boolean = () => true,
) {
  const { ai } = readAiChoice(store.dataDir);
  const current = () => {
    const now = readAiChoice(store.dataDir);
    return (
      active() &&
      !now.unreadable &&
      upkeepOn(store.db) &&
      now.ai.provider === ai.provider &&
      now.ai.model === ai.model &&
      now.ai.autonomous === ai.autonomous &&
      now.ai.sorting === ai.sorting &&
      now.ai.upkeep === ai.upkeep &&
      now.ai.consentId === ai.consentId
    );
  };
  const guarded: Ask = async (s, input) => {
    const version = store.db
      .prepare(`select ${revision("m")} from memory m where m.id=? and ${eligible("m")}`)
      .pluck();
    if (!current() || [...versions].some(([id, v]) => version.get(id) !== v))
      return { kind: "not_ready", why: "upkeep_off", retryAt: new Date(Date.now() + 5000) };
    return ask(s, input);
  };
  return { ask: guarded, current, grant: ai.consentId };
}
