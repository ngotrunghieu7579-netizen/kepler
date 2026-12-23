create table if not exists maintenance_reservation(id text primary key, at text not null);
alter table ai_run add column duration_ms integer;
create table if not exists maintenance_item(
 -- Immutable membership. A review disappearing from the UI is not evidence of repair.
 review text primary key, a text not null, b text not null, av integer not null, bv integer not null,
 captured text not null, outcome text, resolved text, evidence text
);
create table if not exists maintenance_change(
 id integer primary key, review text not null, at text not null, actor text not null,
 keep_id text not null, other_id text not null, keep_version integer not null, other_version integer not null,
 reason text not null, event_id integer not null, undone text
);
create index if not exists maintenance_by_review on maintenance_change(review);
-- The pending_pair index only covers some states. Check either side of any review.
create index if not exists review_first on conflict_review(a);
create index if not exists conflict_action_review on conflict_action(review);
drop trigger if exists sort_section_added;
drop trigger if exists sort_section_changed;
drop trigger if exists sort_section_removed;
drop trigger if exists sort_memory_moved;
create trigger if not exists sort_section_added after insert on topic
when exists(select 1 from meta where key='ai_sorting' and value='on') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_section_changed after update of name,parent_id on topic
when exists(select 1 from meta where key='ai_sorting' and value='on') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_section_removed after delete on topic
when exists(select 1 from meta where key='ai_sorting' and value='on') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
create trigger if not exists sort_memory_moved after update of project_id on memory
when old.project_id is not new.project_id
  and exists(select 1 from meta where key='ai_sorting' and value='on') begin
  insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
  select 'sort_memories','{}','queued',3,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
  where not exists(select 1 from job where kind='sort_memories' and status='queued');
end;
