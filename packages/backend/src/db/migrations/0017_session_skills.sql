-- Which skills a Claude Code session used (enhanced memory). One row per Skill tool call.
--   name           as the call named it, "namespace:name" or "name".
--   skill_id       the installed skill of that name, or null when none matches.
--   skill_version  the lowest stored version whose text matches what the session loaded exactly;
--                  null when no stored version matches. Never chosen by date.
--   content_hash   that version's content_hash, or null.
create table if not exists session_skill (
  session_id     text not null,
  tool_use_id    text not null,
  name           text not null,
  skill_id       text,
  skill_version  integer,
  content_hash   text,
  invoked_at     text,
  primary key (session_id, tool_use_id)
);

create index if not exists session_skill_skill on session_skill (skill_id) where skill_id is not null;

-- The open app refreshes the session when its skills arrive.
create trigger if not exists session_skill_change_insert after insert on session_skill begin
  insert into change_log (tbl, row_id, op) values ('session', new.session_id, 'update');
end;

-- The tool calls of each captured Claude Code session that wrote a memory version, kept so the
-- proof outlives Claude's own files (subagent transcripts are never copied).
create table if not exists session_call (
  tool_use_id  text not null,
  session_id   text not null,
  primary key (tool_use_id, session_id)
);

create index if not exists memory_version_tool_use on memory_version (tool_use_id) where tool_use_id is not null;

-- A pin filled in on a later capture refreshes the app too.
create trigger if not exists session_skill_change_update after update on session_skill begin
  insert into change_log (tbl, row_id, op) values ('session', new.session_id, 'update');
end;

-- Sessions captured before this migration get their skills from Kepler's own copy of the
-- transcript, through a low-priority job that never re-reads Claude's file.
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
