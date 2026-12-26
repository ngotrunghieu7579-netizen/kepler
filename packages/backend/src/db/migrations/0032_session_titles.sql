-- Keep legacy rows unclassified. Only inspect saved copies with the old Codex prefix.
alter table session add column title_origin text;
insert into job (kind, payload, status, priority, run_after, created_at, updated_at)
select 'scan_session', json_object('sessionId', id, 'titleOnly', 1), 'queued', 2,
       strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
  from session
 where client = 'codex' and transcript_path is not null and summary_memory_id is null
   and title like '# Files mentioned by the user: ## %';

-- Resolve placeholders against the current project, without rewriting uncertain historical names.
create view session_display as
select s.rowid as rowid, s.*,
       case when s.title_origin = 'placeholder'
              or (s.title_origin is null and s.client = 'codex'
                  and s.title like '# Files mentioned by the user: ## %')
            then (case s.client when 'codex' then 'Codex' else 'Claude Code' end)
                 || coalesce(' in ' || (select name from project where id = s.project_id), ' session')
            else s.title end as display_title
  from session s;
