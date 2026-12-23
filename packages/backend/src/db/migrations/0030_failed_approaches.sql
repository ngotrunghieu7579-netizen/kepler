-- Failed approaches (issue #60). failed_why set means the memory is an approach that was tried and
-- ruled out, and says why. Any kind of memory can carry it except a session summary (checked in
-- TypeScript). It is searched like the title and the body: a later agent often has only the error text.
-- migrate.ts leaves out a column that is there already; everything else here is safe to run twice.
alter table memory add column failed_why text;
alter table memory_version add column failed_why text;

-- An external-content index cannot gain a column, so it is made again from the memory table.
drop trigger if exists memory_fts_insert;
drop trigger if exists memory_fts_delete;
drop trigger if exists memory_fts_update;
drop table if exists memory_fts;

create virtual table memory_fts using fts5 (
  title, body, failed_why,
  content = 'memory', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

create trigger memory_fts_insert after insert on memory begin
  insert into memory_fts (rowid, title, body, failed_why)
  values (new.rowid, new.title, new.body, new.failed_why);
end;

create trigger memory_fts_delete after delete on memory begin
  insert into memory_fts (memory_fts, rowid, title, body, failed_why)
  values ('delete', old.rowid, old.title, old.body, old.failed_why);
end;

create trigger memory_fts_update after update on memory begin
  insert into memory_fts (memory_fts, rowid, title, body, failed_why)
  values ('delete', old.rowid, old.title, old.body, old.failed_why);
  insert into memory_fts (rowid, title, body, failed_why)
  values (new.rowid, new.title, new.body, new.failed_why);
end;

insert into memory_fts (memory_fts) values ('rebuild');
