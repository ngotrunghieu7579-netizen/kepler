// The deterministic guard behind automatic attribution (spike, chosen mechanism item 3): a version
// Kepler attributed to a Claude Code session automatically carries the MCP call's tool_use id. When
// that session's transcript is captured, every such id written before the transcript's last entry
// must appear in it (or in one of its subagents' transcripts). One that doesn't was a wrong guess,
// for example a reused process id: its session is cleared and both ids go to sessions.log.
import type { Db } from "../db/connection.js";
import { appendLog } from "../logs.js";

/**
 * Clears the automatic session of versions whose tool call is not in `toolUseIds`. Only versions
 * written up to `until` (the transcript's last timestamp) are judged: a later call may not be
 * written to the file yet. Returns how many were cleared. Run it inside the capture's write.
 */
export function confirmAutomaticSessions(
  db: Db,
  dataDir: string,
  sessionId: string,
  toolUseIds: ReadonlySet<string>,
  until: string | null,
): number {
  if (until === null) return 0;
  const rows = db
    .prepare(
      `select rowid, memory_id, version, tool_use_id from memory_version
        where session_id = ? and attribution = 'automatic' and tool_use_id is not null
          and created_at <= ?`,
    )
    .all(sessionId, until) as {
    rowid: number;
    memory_id: string;
    version: number;
    tool_use_id: string;
  }[];
  const clear = db.prepare(
    "update memory_version set session_id = null, attribution = null where rowid = ?",
  );
  let cleared = 0;
  for (const r of rows) {
    if (toolUseIds.has(r.tool_use_id)) continue;
    clear.run(r.rowid);
    cleared++;
    appendLog(
      dataDir,
      "sessions.log",
      `automatic session not confirmed: cleared ${sessionId} from memory ${r.memory_id} version ${r.version}, tool call ${r.tool_use_id} is not in its transcript`,
    );
  }
  return cleared;
}
