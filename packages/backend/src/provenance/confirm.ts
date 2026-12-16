// The deterministic guard behind automatic attribution (spike, chosen mechanism item 3). A version
// Kepler attributed to a Claude Code session automatically carries the MCP call's tool_use id, and
// a call's id is written to exactly one session's transcript. So when session B is captured and one
// of its calls stamped a version with another session S, that guess was wrong (a reused process
// id, a stale live-session record): unless S's own copy holds the call too (a fork copies history),
// the version's session is cleared. Only positive proof clears; a call found nowhere stays as is.
import { existsSync } from "node:fs";
import type { Db } from "../db/connection.js";
import { resolveInsideDataDir } from "../db/safe-ids.js";
import { readTranscriptFile, scanEntries } from "../transcripts/read.js";
import { toolUseIds } from "../transcripts/tool-calls.js";

/** The ids of S's calls from Kepler's copy of its transcript; null when the copy can't be read. */
function storedCalls(db: Db, dataDir: string, sessionId: string): Set<string> | null {
  const row = db.prepare("select transcript_path from session where id = ?").get(sessionId) as
    | { transcript_path: string | null }
    | undefined;
  if (!row?.transcript_path) return null;
  const copy = resolveInsideDataDir(dataDir, row.transcript_path);
  if (!copy || !existsSync(copy)) return null;
  try {
    return toolUseIds(scanEntries(readTranscriptFile(copy)).entries);
  } catch {
    return null;
  }
}

/**
 * Records which of session B's calls wrote memory versions, then clears the automatic session of
 * versions that one of those calls stamped with a different session. Run it inside the capture's
 * write; it returns the lines for sessions.log, to append once the write has committed.
 */
export function confirmAutomaticSessions(
  db: Db,
  dataDir: string,
  sessionId: string,
  calls: ReadonlySet<string>,
): string[] {
  const wrote = db.prepare("select 1 from memory_version where tool_use_id = ? limit 1");
  const remember = db.prepare(
    "insert or ignore into session_call (tool_use_id, session_id) values (?, ?)",
  );
  for (const id of calls) if (wrote.get(id)) remember.run(id, sessionId);

  const suspects = db
    .prepare(
      `select v.rowid, v.memory_id, v.version, v.tool_use_id, v.session_id from memory_version v
         join session_call c on c.tool_use_id = v.tool_use_id and c.session_id = ?
        where v.attribution = 'automatic' and v.changed_by = 'claude-code'
          and v.session_id is not null and v.session_id <> ?
          and not exists (select 1 from session_call o
                           where o.tool_use_id = v.tool_use_id and o.session_id = v.session_id)`,
    )
    .all(sessionId, sessionId) as {
    rowid: number;
    memory_id: string;
    version: number;
    tool_use_id: string;
    session_id: string;
  }[];
  const clear = db.prepare(
    "update memory_version set session_id = null, attribution = null where rowid = ?",
  );
  const copies = new Map<string, Set<string> | null>();
  const lines: string[] = [];
  for (const v of suspects) {
    if (!copies.has(v.session_id)) copies.set(v.session_id, storedCalls(db, dataDir, v.session_id));
    const own = copies.get(v.session_id);
    if (own === null || own === undefined || own.has(v.tool_use_id)) continue; // can't tell, or a fork
    clear.run(v.rowid);
    lines.push(
      `automatic session corrected: memory ${v.memory_id} version ${v.version} was stamped ${v.session_id}, but its tool call ${v.tool_use_id} belongs to ${sessionId}; session cleared`,
    );
  }
  return lines;
}
