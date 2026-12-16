// Explicit versus automatic session (decision 7): an explicit session_id must exist; when it
// disagrees with the session Kepler resolved itself, the automatic one wins, with a warning to the
// caller and a line in sessions.log naming both.
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { appendLog } from "../logs.js";
import { callScope, type VersionProvenance } from "./scope.js";

export function attribute(
  store: Store,
  explicit: string | undefined,
): VersionProvenance & { warning?: string } {
  const automatic = callScope().automaticSession;
  if (explicit !== undefined) {
    const found = store.db.prepare("select 1 from session where id = ?").get(explicit);
    if (!found) {
      throw new KeplerError(
        "invalid",
        `No session with id ${explicit}. Leave session_id out, or pass an id from session_list.`,
      );
    }
  }
  if (explicit === undefined || explicit === automatic || automatic === null) {
    if (automatic !== null) return { sessionId: automatic, attribution: "automatic" };
    if (explicit !== undefined) return { sessionId: explicit, attribution: "explicit" };
    return { sessionId: null, attribution: null };
  }
  appendLog(
    store.dataDir,
    "sessions.log",
    `session_id mismatch: kept automatic ${automatic}, ignored explicit ${explicit}`,
  );
  return {
    sessionId: automatic,
    attribution: "automatic",
    warning: `Saved with this session (id ${automatic}), not the session_id you passed (${explicit}).`,
  };
}
