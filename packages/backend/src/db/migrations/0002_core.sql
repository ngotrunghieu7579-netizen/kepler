-- 0002: milestone 1 core schema: projects, sessions, links, documents, full-text search, jobs.
-- Enums (to_type, status, kind) are validated in ops/ with zod, not with CHECK constraints.
-- Times are ISO-8601 UTC text.

create table project (
  id          text primary key,
  slug        text not null unique,
  name        text not null,
  description text not null default '',
  color       text not null,
  archived    integer not null default 0 check (archived in (0, 1)),
  created_by  text not null,
  created_at  text not null,
  updated_at  text not null
);

-- Folders that belong to a project. key is the normalized path (compared), path is as given.
create table project_path (
  key         text primary key,
  path        text not null,
  project_id  text not null references project (id),
  created_at  text not null
);

-- Folders the user told Kepler to leave alone.
create table ignored_path (
  key         text primary key,
  path        text not null,
  created_at  text not null
);

create table session (
  id                 text primary key,
  client             text not null,
  project_id         text,
  cwd                text,
  title              text not null,
  started_at         text not null,
  ended_at           text,
  summary_memory_id  text,
  transcript_path    text,
  archived           integer not null default 0 check (archived in (0, 1)),
  created_at         text not null,
  updated_at         text not null
);

create index session_project_started on session (project_id, started_at desc);
create index memory_project on memory (project_id);
create index memory_session on memory (session_id);

create table link (
  from_id     text not null,
  to_id       text not null,
  to_type     text not null,           -- memory | session | document
  kind        text not null,
  created_by  text not null,
  created_at  text not null,
  primary key (from_id, to_id, kind)
);

create index link_to on link (to_id);

create table document (
  id             text primary key,
  project_id     text not null,
  path           text not null,        -- relative to the project's docs folder, '/'-separated
  title          text not null,
  hash           text not null,
  recycled       integer not null default 0 check (recycled in (0, 1)),
  recycled_path  text,
  created_at     text not null,
  updated_at     text not null
);

create unique index document_live_path on document (project_id, path) where recycled = 0;

create table doc_version (
  doc_id      text not null references document (id),
  version     integer not null,
  content     text not null,
  hash        text not null,
  changed_by  text not null,
  reason      text,
  created_at  text not null,
  primary key (doc_id, version)
);

create table doc_chunk (
  id      integer primary key,
  doc_id  text not null,
  seq     integer not null,
  heading text not null,
  text    text not null
);

create index doc_chunk_doc on doc_chunk (doc_id, seq);

-- Full-text search: external-content tables kept in step by triggers.
create virtual table memory_fts using fts5 (
  title, body,
  content = 'memory', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

create trigger memory_fts_insert after insert on memory begin
  insert into memory_fts (rowid, title, body) values (new.rowid, new.title, new.body);
end;

create trigger memory_fts_delete after delete on memory begin
  insert into memory_fts (memory_fts, rowid, title, body) values ('delete', old.rowid, old.title, old.body);
end;

create trigger memory_fts_update after update on memory begin
  insert into memory_fts (memory_fts, rowid, title, body) values ('delete', old.rowid, old.title, old.body);
  insert into memory_fts (rowid, title, body) values (new.rowid, new.title, new.body);
end;

create virtual table doc_chunk_fts using fts5 (
  heading, text,
  content = 'doc_chunk', content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

create trigger doc_chunk_fts_insert after insert on doc_chunk begin
  insert into doc_chunk_fts (rowid, heading, text) values (new.id, new.heading, new.text);
end;

create trigger doc_chunk_fts_delete after delete on doc_chunk begin
  insert into doc_chunk_fts (doc_chunk_fts, rowid, heading, text) values ('delete', old.id, old.heading, old.text);
end;

create trigger doc_chunk_fts_update after update on doc_chunk begin
  insert into doc_chunk_fts (doc_chunk_fts, rowid, heading, text) values ('delete', old.id, old.heading, old.text);
  insert into doc_chunk_fts (rowid, heading, text) values (new.id, new.heading, new.text);
end;

-- Background work queue and cross-process leases.
create table job (
  id          integer primary key autoincrement,
  kind        text not null,
  payload     text not null,           -- JSON
  status      text not null,           -- queued | running | done | failed
  attempts    integer not null default 0,
  run_after   text not null,
  last_error  text,
  created_at  text not null,
  updated_at  text not null
);

create index job_status_run_after on job (status, run_after);

create table lease (
  name        text primary key,
  holder      text not null,
  expires_at  text not null
);

create table meta (
  key    text primary key,
  value  text not null
);

-- Live updates for the new tables (memory's triggers are in 0001).
create trigger project_change_insert after insert on project begin
  insert into change_log (tbl, row_id, op) values ('project', new.id, 'insert');
end;

create trigger project_change_update after update on project begin
  insert into change_log (tbl, row_id, op) values ('project', new.id, 'update');
end;

create trigger project_change_delete after delete on project begin
  insert into change_log (tbl, row_id, op) values ('project', old.id, 'delete');
end;

create trigger session_change_insert after insert on session begin
  insert into change_log (tbl, row_id, op) values ('session', new.id, 'insert');
end;

create trigger session_change_update after update on session begin
  insert into change_log (tbl, row_id, op) values ('session', new.id, 'update');
end;

create trigger session_change_delete after delete on session begin
  insert into change_log (tbl, row_id, op) values ('session', old.id, 'delete');
end;

create trigger document_change_insert after insert on document begin
  insert into change_log (tbl, row_id, op) values ('document', new.id, 'insert');
end;

create trigger document_change_update after update on document begin
  insert into change_log (tbl, row_id, op) values ('document', new.id, 'update');
end;

create trigger document_change_delete after delete on document begin
  insert into change_log (tbl, row_id, op) values ('document', old.id, 'delete');
end;

create trigger project_path_change_insert after insert on project_path begin
  insert into change_log (tbl, row_id, op) values ('project_path', new.project_id, 'insert');
end;

create trigger project_path_change_update after update on project_path begin
  insert into change_log (tbl, row_id, op) values ('project_path', new.project_id, 'update');
end;

create trigger project_path_change_delete after delete on project_path begin
  insert into change_log (tbl, row_id, op) values ('project_path', old.project_id, 'delete');
end;

create trigger link_change_insert after insert on link begin
  insert into change_log (tbl, row_id, op) values ('link', new.from_id, 'insert');
end;

create trigger link_change_update after update on link begin
  insert into change_log (tbl, row_id, op) values ('link', new.from_id, 'update');
end;

create trigger link_change_delete after delete on link begin
  insert into change_log (tbl, row_id, op) values ('link', old.from_id, 'delete');
end;

-- Backfill: memories written before this migration become searchable and get embedded.
insert into memory_fts (memory_fts) values ('rebuild');

insert into job (kind, payload, status, attempts, run_after, created_at, updated_at)
select 'embed_memory', json_object('memoryId', id), 'queued', 0,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
from memory;
