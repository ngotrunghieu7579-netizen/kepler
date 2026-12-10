-- 0001: just enough for the scaffold slice. Milestone 1 adds projects, links, sessions,
-- documents, jobs, FTS5 and vectors in later numbered files.
-- Enums (kind, scope, source) are validated in ops/ with zod, not with CHECK constraints,
-- so later values can be added without rebuilding the table.
-- Times are ISO-8601 UTC text, e.g. 2026-12-02T21:30:00.000Z.

create table memory (
  id          text primary key,
  title       text not null,
  body        text not null,
  kind        text not null,           -- fact | preference | decision | event | note | session_summary
  scope       text not null,           -- general | project
  project_id  text,                    -- set when scope = 'project' (project table arrives in milestone 1)
  source      text not null,           -- claude-code | claude-desktop | summarizer | user
  session_id  text,
  pinned      integer not null default 0 check (pinned in (0, 1)),
  archived    integer not null default 0 check (archived in (0, 1)),
  created_at  text not null,
  updated_at  text not null
);

create index memory_updated_at on memory (updated_at desc);

-- Every version of a memory, including the first. Nothing is overwritten without trace.
create table memory_version (
  memory_id   text not null references memory (id) on delete cascade,
  version     integer not null,
  title       text not null,
  body        text not null,
  kind        text not null,
  scope       text not null,
  project_id  text,
  pinned      integer not null,
  archived    integer not null,
  changed_by  text not null,           -- the caller: claude-code | claude-desktop | summarizer | user
  reason      text,
  created_at  text not null,
  primary key (memory_id, version)
);

-- Live updates: every change from any process lands here; the app's back-end host polls max(id).
-- AUTOINCREMENT so ids never go backwards after old rows are pruned.
create table change_log (
  id      integer primary key autoincrement,
  tbl     text not null,
  row_id  text not null,
  op      text not null,               -- insert | update | delete
  at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create trigger memory_change_insert after insert on memory begin
  insert into change_log (tbl, row_id, op) values ('memory', new.id, 'insert');
end;

create trigger memory_change_update after update on memory begin
  insert into change_log (tbl, row_id, op) values ('memory', new.id, 'update');
end;

create trigger memory_change_delete after delete on memory begin
  insert into change_log (tbl, row_id, op) values ('memory', old.id, 'delete');
end;
