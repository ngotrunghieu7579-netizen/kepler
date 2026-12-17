-- The commits and PRs a Claude Code session made, read from its transcript (enhanced memory,
-- phase 2). Shown through the session, never attached to a memory.
--   kind  'commit' or 'pr' (checked in TypeScript)
--   ref   the sha as git printed it, or the PR number
--   repo  the folder for a commit, owner/repo for a PR
create table if not exists session_commit (
  session_id   text not null,
  tool_use_id  text not null,
  kind         text not null,
  ref          text not null,
  repo         text,
  title        text,
  url          text,
  at           text,
  primary key (session_id, tool_use_id, kind, ref)
);

create trigger if not exists session_commit_change_insert after insert on session_commit begin
  insert into change_log (tbl, row_id, op) values ('session', new.session_id, 'update');
end;

-- Sessions captured before this migration get their commits from Kepler's own copy, through the
-- same low-priority scan as 0017 (it reads skills and commits), queued once.
insert into job (kind, payload, status, priority, run_after, created_at, updated_at)
select 'scan_session', json_object('sessionId', s.id), 'queued', 2,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from session s
 where s.client = 'claude-code'
   and s.transcript_path is not null
   and not exists (select 1 from job j
                    where j.kind = 'scan_session' and j.status = 'queued'
                      and j.payload = json_object('sessionId', s.id));
