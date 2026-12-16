-- An append-only log of every reference added to or removed from a memory (enhanced memory).
-- The link table keeps only what is live now; link_event says when each link arrived and left,
-- against which version of the memory, by whom, and the target's version when it was recorded.
--   event           'added' or 'removed' (checked in TypeScript, not here)
--   memory_version  the from-memory's newest version at that moment
--   actor           a Caller, or 'system' when the database removed the link itself
--   stamp           JSON: {"version":n} memory or document, {"contentHash":"…"} skill,
--                   {"revision":n} handoff; null for session, attachment, and every removal
create table if not exists link_event (
  id             integer primary key autoincrement,
  from_id        text not null,
  to_id          text not null,
  to_type        text not null,
  kind           text not null,
  event          text not null,
  memory_version integer,
  actor          text not null,
  reason         text,
  stamp          text,
  created_at     text not null
);
create index if not exists link_event_from on link_event (from_id, id);
create index if not exists link_event_to on link_event (to_id);

-- TypeScript paths log their removal (with the real actor) before deleting, so this stays silent
-- for them. It catches every other delete: the 0011 review trigger, document and memory purges.
create trigger if not exists link_event_backstop after delete on link
when coalesce((select e.event from link_event e
               where e.from_id = old.from_id and e.to_id = old.to_id and e.kind = old.kind
               order by e.id desc limit 1), '') <> 'removed'
begin
  insert into link_event (from_id, to_id, to_type, kind, event, memory_version, actor, reason, stamp, created_at)
  values (old.from_id, old.to_id, old.to_type, old.kind, 'removed',
          (select max(version) from memory_version where memory_id = old.from_id),
          'system', null, null, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
end;

-- Links made before this log existed: one 'added' event each, with no stamp (never recorded).
-- Re-runnable: it skips every link that already has an event.
insert into link_event (from_id, to_id, to_type, kind, event, memory_version, actor, reason, stamp, created_at)
select l.from_id, l.to_id, l.to_type, l.kind, 'added',
       coalesce((select max(v.version) from memory_version v
                 where v.memory_id = l.from_id and v.created_at <= l.created_at), 1),
       l.created_by, null, null, l.created_at
from link l
where not exists (select 1 from link_event e where e.from_id = l.from_id and e.to_id = l.to_id and e.kind = l.kind)
order by l.created_at, l.rowid;
