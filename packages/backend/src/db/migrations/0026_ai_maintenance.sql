-- One row per call that reached a model. No prompt, memory text or reply is ever stored here.
create table if not exists ai_run (
  id integer primary key,
  task text not null,
  provider text not null,
  model text not null,
  outcome text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  at text not null
);
create index if not exists ai_run_at on ai_run(at);

-- What the AI last looked at when it left a memory loose, so the same question is not paid for twice.
create table if not exists sort_attempt (
  memory_id text primary key references memory(id) on delete cascade,
  fingerprint text not null,
  at text not null
);

alter table conflict_review add column verdict text;
alter table conflict_review add column newer text;
alter table conflict_review add column point text;

-- Every pair of revisions the AI has judged, 'fine' ones too: a pair is paid for once.
create table if not exists conflict_judged (
  a text not null references memory(id) on delete cascade,
  b text not null references memory(id) on delete cascade,
  av integer not null, bv integer not null,
  verdict text not null,
  at text not null,
  primary key (a, b, av, bv),
  check (a < b)
) without rowid;
create index if not exists conflict_judged_second on conflict_judged(b);
-- 0011's review_unlink asks for a new comparison when a replacement is removed: forget the old answer.
create trigger if not exists judged_unlink after delete on link when old.kind='supersedes' begin
  delete from conflict_judged where (a=old.from_id and b=old.to_id) or (a=old.to_id and b=old.from_id);
end;

-- The local contradiction model is retired. 'conflict_model' is now 'ai' or 'off', and mirrors
-- config.json's ai.upkeep (ai/upkeep.ts) because 0011's triggers can only read the database.
delete from conflict_review where state='possible' and model in ('small','multi');
delete from job where kind='check_conflicts' and status='queued';
delete from meta where key='conflict_error';
update meta set value='off' where key='conflict_model' and value in ('small','multi');

-- Memories AI sorting must leave loose. hash null: someone made it loose by hand, so never. A hash of
-- its title and body: the user undid the AI's filing, so not until the text changes.
create table if not exists sort_hold (
  memory_id text primary key references memory(id) on delete cascade,
  hash text,
  at text not null
);

-- One sorting run that filed something, for "Undo". topic_id has no key: a section can go and return.
create table if not exists sort_batch (id text primary key, at text not null);
create table if not exists sort_batch_item (
  batch_id text not null references sort_batch(id) on delete cascade,
  memory_id text not null references memory(id) on delete cascade,
  topic_id text not null,
  primary key (batch_id, memory_id)
) without rowid;
create index if not exists sort_batch_item_memory on sort_batch_item(memory_id);

-- A change to the sections, or a memory arriving in another project, asks for one sorting run, ten
-- minutes later so a burst of changes is one run. Triggers, because several paths write topics.
create trigger if not exists sort_section_added after insert on topic
when exists(select 1 from meta where key='conflict_model' and value='ai') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_section_changed after update of name,parent_id on topic
when exists(select 1 from meta where key='conflict_model' and value='ai') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_section_removed after delete on topic
when exists(select 1 from meta where key='conflict_model' and value='ai') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_memory_moved after update of project_id on memory
when old.project_id is not new.project_id
  and exists(select 1 from meta where key='conflict_model' and value='ai') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;

-- A check the model would not answer (refused, cut off, unreadable) is narrowed to the memory that
-- causes it. Such a pair is in conflict_judged as 'skipped': asked, never answered, never a
-- suggestion and not 'fine'. A memory that does it with several neighbours is left out altogether,
-- until its text changes.
create table if not exists conflict_narrow (
  memory_id text primary key references memory(id) on delete cascade,
  version integer not null,
  state text not null
);
create table if not exists conflict_unanswerable (
  memory_id text primary key references memory(id) on delete cascade,
  version integer not null,
  at text not null
);
