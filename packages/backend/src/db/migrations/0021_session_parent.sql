-- Parents may arrive later. Reuse the local scan for existing copies.
create table if not exists session_parent (
  id text primary key references session(id) on delete cascade,
  parent_session_id text not null check (parent_session_id <> id)
);
insert into job (kind, payload, status, priority, run_after, created_at, updated_at)
select 'scan_session', json_object('sessionId', s.id), 'queued', 2,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from session s
 where s.client = 'codex'
   and s.transcript_path is not null
   and not exists (select 1 from job j
                    where j.kind = 'scan_session' and j.status in ('queued', 'running')
                      and j.payload = json_object('sessionId', s.id));
