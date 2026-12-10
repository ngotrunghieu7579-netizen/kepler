-- 0006: milestone 4: stored layouts for the space (spec §4). The `layout` job writes a run; the
-- window shows the run named by meta `layout_applied_run`, which moves only at host start or on
-- Refresh layout. The job keeps the newest 3 runs (and the applied one); a run's rows go with it.
create table layout_run (
  id            integer primary key,
  created_at    text not null,
  memory_count  integer not null,
  by_meaning    integer not null,      -- 0 when no memory had a vector: fallback slots only
  sun_inner     real not null,
  sun_outer     real not null,
  extent        real not null          -- the farthest band edge from the sun
);

create table layout_planet (
  run_id      integer not null references layout_run (id) on delete cascade,
  project_id  text not null,
  x           real,
  z           real,
  radius      real,
  band_inner  real,
  band_outer  real,
  primary key (run_id, project_id)
);

-- x, z: the arranged place. ux, uy: the aligned UMAP point (null for a fallback slot), kept so
-- the next run can be aligned to this one.
create table layout_moon (
  run_id      integer not null references layout_run (id) on delete cascade,
  memory_id   text not null,
  project_id  text,
  x           real,
  z           real,
  ux          real,
  uy          real,
  primary key (run_id, memory_id)
);

-- Live updates: a new run, and a change of the applied run (rowId '*': read the layout again).
create trigger layout_run_change_insert after insert on layout_run begin
  insert into change_log (tbl, row_id, op) values ('layout', new.id, 'insert');
end;

create trigger layout_applied_change_insert after insert on meta
when new.key = 'layout_applied_run' begin
  insert into change_log (tbl, row_id, op) values ('layout', '*', 'update');
end;

create trigger layout_applied_change_update after update on meta
when new.key = 'layout_applied_run' begin
  insert into change_log (tbl, row_id, op) values ('layout', '*', 'update');
end;
