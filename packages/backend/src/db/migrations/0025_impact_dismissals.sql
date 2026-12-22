-- "Still true": the user checked an item that mentions an earlier approach and it still holds.
-- The answer covers exactly these versions. When either side changes, the match shows again.
create table if not exists impact_dismissal (
  source_id         text not null references memory (id) on delete cascade,
  source_version    integer not null,
  previous_id       text not null references memory (id) on delete cascade,
  previous_version  integer not null,
  target_type       text not null,      -- memory | document | handoff
  target_id         text not null,
  target_version    text not null,
  created_at        text not null,
  primary key (source_id, source_version, previous_id, previous_version, target_type, target_id, target_version)
);
create index if not exists impact_dismissal_previous on impact_dismissal (previous_id);

create trigger if not exists impact_dismissal_insert after insert on impact_dismissal begin
  insert into change_log (tbl, row_id, op) values ('impact_dismissal', new.source_id, 'insert');
end;
create trigger if not exists impact_dismissal_delete after delete on impact_dismissal begin
  insert into change_log (tbl, row_id, op) values ('impact_dismissal', old.source_id, 'delete');
end;
