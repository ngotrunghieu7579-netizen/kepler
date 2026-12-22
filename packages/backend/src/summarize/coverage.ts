// Which finished sessions have a summary, and "Summarize all" for the ones that don't.
import { resolve } from "node:path";
import { isOwnRun } from "../capture/own-runs.js";
import { type Store, writeTx } from "../db/open.js";
import {
  copyTranscripts,
  markAutoSummarizeSince,
  queueBacklog,
  type ScanOptions,
} from "../import/backlog.js";

/** Every finished session counts in exactly one field, except `total`: those that need a summary. */
export interface SummaryCoverage {
  total: number;
  summarized: number;
  /** Queued or running now. */
  waiting: number;
  failed: number;
  /** Need one and nothing is queued: what "Summarize all" would queue. */
  missing: number;
  /** Not counted in total: opened and closed without a message. */
  empty: number;
  /** Not counted in total: run by another session, whose own summary covers them. */
  subagents: number;
}

type State = Exclude<keyof SummaryCoverage, "total">;

/**
 * The state of every finished, unarchived session, in one query. "empty" also covers a transcript
 * with no text, and a summary the user deleted forever: neither is to be written again unasked.
 * A summary with summarized_bytes = 0 was written by an agent or the user, and is kept.
 */
const STATES = `
with summary_job as (
  select json_extract(payload, '$.sessionId') as sid, max(id) as latest,
    max(status in ('queued', 'running')) as pending
  from job where kind = 'summarize_session' group by sid
), capture_job as (
  select distinct json_extract(payload, '$.sessionId') as sid
  from job where kind = 'capture_session' and status in ('queued', 'running')
    -- Not one put off for a file that may never come: that session is shown as empty.
    and run_after <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
), child as (
  select id from session_parent union select id from session_model where delegated = 1
)
select s.id, s.cwd, s.summary_memory_id is null as unsummarized,
  case
    when s.id in (select id from child) then 'subagents'
    when sj.pending = 1 then 'waiting'
    when j.status = 'failed'
      and (s.summary_memory_id is null or s.transcript_bytes > s.summarized_bytes) then 'failed'
    when s.summary_memory_id is not null
      and (s.transcript_bytes <= s.summarized_bytes or s.summarized_bytes = 0) then 'summarized'
    when s.summary_memory_id is not null then 'missing'
    when s.transcript_path is null then
      case when c.sid is null then 'empty' else 'waiting' end
    when s.transcript_bytes <= s.summarized_bytes then 'empty'
    else 'missing'
  end as state
from session s
left join summary_job sj on sj.sid = s.id
left join job j on j.id = sj.latest
left join capture_job c on c.sid = s.id
where s.ended_at is not null and s.archived = 0`;

interface Row {
  id: string;
  cwd: string | null;
  unsummarized: 0 | 1;
  state: State;
}

/** STATES without Memento's own runs, which older versions may have recorded. */
function states(store: Store): Row[] {
  const own = new Map<string | null, boolean>();
  return (store.db.prepare(STATES).all() as Row[]).filter((r) => {
    let skip = own.get(r.cwd);
    if (skip === undefined) {
      skip = isOwnRun(r.cwd, store.dataDir);
      own.set(r.cwd, skip);
    }
    return !skip;
  });
}

export function summaryCoverage(store: Store): SummaryCoverage {
  const n = { summarized: 0, waiting: 0, failed: 0, missing: 0, empty: 0, subagents: 0 };
  for (const row of states(store)) n[row.state]++;
  return { total: n.summarized + n.waiting + n.failed + n.missing, ...n };
}

/**
 * Queues a backlog summary for every session that needs one and has none queued, whatever its
 * age, after copying transcripts not yet captured. The user asks for this, so it also counts as
 * agreeing to automatic summaries. Returns how many it queued; the caller starts the worker.
 */
export async function summarizeAll(store: Store, options: ScanOptions = {}): Promise<number> {
  markAutoSummarizeSince(store, options.now ?? new Date());
  const projectsDir = options.projectsDir ? resolve(options.projectsDir) : undefined;
  await copyTranscripts(store, { ...options, ...(projectsDir ? { projectsDir } : {}) });
  // Chosen and queued in one transaction, so two calls at once queue nothing twice.
  return writeTx(store, () => {
    const todo = states(store).filter((r) => r.state === "missing" || r.state === "failed");
    const forget = store.db.prepare(
      `delete from job where kind = 'summarize_session' and status = 'failed'
         and json_extract(payload, '$.sessionId') = ?`,
    );
    // Without a summary there is nothing to continue: start from the beginning.
    const restart = store.db.prepare("update session set summarized_bytes = 0 where id = ?");
    for (const r of todo) {
      if (r.state !== "failed") continue;
      forget.run(r.id);
      if (r.unsummarized) restart.run(r.id);
    }
    queueBacklog(
      store,
      todo.map((r) => r.id),
    );
    return todo.length;
  });
}
