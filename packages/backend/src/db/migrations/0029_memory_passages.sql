-- Derived, local-only search data. No passage text or independent memory records.
create table if not exists memory_passage (
  memory_id text not null references memory(id) on delete cascade,
  revision integer not null,
  generation text not null,
  start_offset integer not null,
  end_offset integer not null,
  embedding blob not null,
  primary key(memory_id, start_offset)
) without rowid;

-- Invalidate synchronously, including writes outside the ordinary memory ops.
create trigger if not exists invalidate_memory_passages
after update of title,body,kind,project_id,archived on memory
when old.title is not new.title or old.body is not new.body or old.kind is not new.kind
  or old.project_id is not new.project_id or old.archived is not new.archived
begin
  delete from memory_passage where memory_id = old.id;
end;
