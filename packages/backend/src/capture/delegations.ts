import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import type { Db } from "../db/connection.js";
import type { Store } from "../db/open.js";
import { recordParent } from "../db/session-parent.js";
import { homeDir } from "../platform.js";

type Client = "codex" | "claude-code";
type Endpoint = { id: string; client: Client; model: string | null };
export type Delegation = { parent: Endpoint; child: Endpoint };

// T3 owns the delegation, while the provider owns each transcript. Resolve
// the parent through the *launching run*, never the thread's current model.
// Read only identifiers and model metadata, never task prompts or results.
const LINKS = `
select p.driver parentDriver,c.driver childDriver,
 json_extract(p.payload_json,'$.nativeThreadRef.nativeId') parentId,
 json_extract(c.payload_json,'$.nativeThreadRef.nativeId') childId,
 coalesce((select json_extract(t.payload_json,'$.model')
    from orchestration_v2_projection_provider_turns t
    where t.provider_thread_id=p.provider_thread_id and t.run_attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    order by t.ordinal desc limit 1), json_extract(r.payload_json,'$.modelSelection.model')) parentModel,
 coalesce((select json_extract(t.payload_json,'$.model')
    from orchestration_v2_projection_provider_turns t
    where t.provider_thread_id=c.provider_thread_id
    order by t.ordinal limit 1), json_extract(s.payload_json,'$.model')) childModel
from orchestration_v2_projection_subagents s
join orchestration_v2_projection_runs r on r.run_id=s.run_id and r.thread_id=s.thread_id
join orchestration_v2_projection_provider_threads p on p.provider_thread_id=r.provider_thread_id and p.thread_id=s.thread_id
join orchestration_v2_projection_provider_threads c on c.provider_thread_id=s.provider_thread_id and c.thread_id=s.child_thread_id
join orchestration_v2_projection_threads root on root.thread_id=s.thread_id
join orchestration_v2_projection_threads child on child.thread_id=s.child_thread_id
where s.origin='app_owned' and root.deleted_at is null and child.deleted_at is null
  and json_extract(child.payload_json,'$.lineage.relationshipToParent')='subagent'
  and json_extract(child.payload_json,'$.lineage.parentThreadId')=s.thread_id
  and json_extract(p.payload_json,'$.nativeThreadRef.strength')='strong'
  and json_extract(c.payload_json,'$.nativeThreadRef.strength')='strong'
  and json_extract(p.payload_json,'$.nativeThreadRef.driver')=p.driver
  and json_extract(c.payload_json,'$.nativeThreadRef.driver')=c.driver
order by s.started_at`;

function endpoint(id: unknown, driver: unknown, model: unknown): Endpoint | undefined {
  const client = driver === "codex" ? "codex" : driver === "claudeAgent" ? "claude-code" : null;
  if (
    !client ||
    typeof id !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
  )
    return;
  return {
    id,
    client,
    model: typeof model === "string" && /^[a-zA-Z0-9._-]{1,96}$/.test(model) ? model : null,
  };
}

export function readDelegations(store: Store, file?: string): Delegation[] {
  // Do not let previews, tests or other isolated profiles read the live workspace.
  if (!file && resolve(store.dataDir) !== resolve(homeDir(), "Kepler")) return [];
  const path = file ?? join(homeDir(), ".t3", "userdata", "statev2.sqlite");
  if (!existsSync(path)) return [];
  let source: Database.Database | undefined;
  try {
    source = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
    source.pragma("trusted_schema = OFF");
    const rows = source.prepare(LINKS).all() as Record<string, unknown>[];
    const links = new Map<string, Delegation | null>();
    for (const row of rows) {
      const parent = endpoint(row.parentId, row.parentDriver, row.parentModel);
      const child = endpoint(row.childId, row.childDriver, row.childModel);
      if (!parent || !child || parent.id === child.id) continue;
      const prior = links.get(child.id);
      if (prior === null || (prior && prior.parent.id !== parent.id)) {
        links.set(child.id, null);
        continue;
      }
      links.set(child.id, { parent, child });
    }
    return [...links.values()].filter((link): link is Delegation => link !== null);
  } catch {
    // Optional integration. A locked or unfamiliar database cannot block normal capture.
    return [];
  } finally {
    source?.close();
  }
}

// Run in the session write transaction, including when older rows are linked.
export function applyDelegation(db: Db, { parent, child }: Delegation) {
  const row = db.prepare("select client from session where id=?").pluck();
  if (row.get(parent.id) !== parent.client || row.get(child.id) !== child.client) return;
  const prior = db
    .prepare("select parent_session_id from session_parent where id=?")
    .pluck()
    .get(child.id);
  if (prior && prior !== parent.id) return;
  if (!prior) recordParent(db, child.id, parent.id);
  const model = db.prepare(`insert into session_model(id,model,delegated) values(?,?,?)
 on conflict(id) do update set model=coalesce(excluded.model,session_model.model),delegated=max(excluded.delegated,session_model.delegated)
 where (excluded.model is not null and excluded.model is not session_model.model) or excluded.delegated>session_model.delegated`);
  model.run(parent.id, parent.model, 0);
  model.run(child.id, child.model, 1);
}
