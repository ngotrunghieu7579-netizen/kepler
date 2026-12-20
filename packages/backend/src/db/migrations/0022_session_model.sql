-- Native provider identity stays on session. Only explicitly delegated
-- children can cross provider boundaries in the Sessions tree.
create table if not exists session_model (
  id text primary key references session(id) on delete cascade,
  model text,
  delegated integer not null check (delegated in (0,1))
);
create trigger if not exists session_model_insert after insert on session_model begin
  insert into change_log(tbl,row_id,op) values('session', new.id, 'update');
end;
create trigger if not exists session_model_update after update on session_model begin
  insert into change_log(tbl,row_id,op) values('session', new.id, 'update');
end;
