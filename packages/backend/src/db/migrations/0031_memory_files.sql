-- Files a memory relies on (issue #59), apart from files kept as evidence. Each row holds the
-- fingerprint the memory was last checked against and what the worker found since. Safe to run twice.
create table if not exists memory_file (
  memory_id   text not null references memory (id) on delete cascade,
  path        text not null collate nocase,
  added_by    text not null,
  added_at    text not null,
  baseline    text,      -- sha256 | 'missing' | 'unknown' (changed before it was first read) | null (not read yet)
  found       text,      -- sha256 | 'missing' | null (not read yet)
  blocked     text,      -- why the last check could not look: 'no_access' | 'unreadable' | null
  size        integer,   -- with mtime_ms: the file as it was when last read, so an untouched one is not hashed again
  mtime_ms    real,
  changed_at  text,      -- when found last became something else
  checked_at  text,
  primary key (memory_id, path)
);

create trigger if not exists memory_file_insert after insert on memory_file begin
  insert into change_log (tbl, row_id, op) values ('memory_file', new.memory_id, 'insert');
end;
create trigger if not exists memory_file_update after update on memory_file
when old.baseline is not new.baseline or old.found is not new.found or old.blocked is not new.blocked begin
  insert into change_log (tbl, row_id, op) values ('memory_file', new.memory_id, 'update');
end;
create trigger if not exists memory_file_delete after delete on memory_file begin
  insert into change_log (tbl, row_id, op) values ('memory_file', old.memory_id, 'delete');
end;
