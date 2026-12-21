alter table topic add column parent_id text references topic(id) on delete set null;
-- Topic hierarchy: a topic may sit under another topic of the same scope (a section). NULL is the
-- top level. Names stay unique in the whole scope (topic_name), so a hint, an old name or a merge
-- still leads to exactly one topic whatever its depth. Cycles and the depth limit are checked by
-- the back end (db/topic-tree.ts) before writing, because a trigger can't walk the tree; these
-- triggers only guard against a mistake: a topic is never its own parent, and a parent belongs to
-- the same scope. The alter above is skipped by migrate.ts when the column exists, so the rest is
-- safe to run twice, like 0009 to 0013.
create index if not exists topic_children on topic(parent_id);
create trigger if not exists topic_parent_insert before insert on topic
when new.parent_id is not null and (
  new.parent_id = new.id
  or not exists(select 1 from topic where id=new.parent_id)
  or (select project_id from topic where id=new.parent_id) is not new.project_id
) begin
  select raise(abort, 'topic parent');
end;
create trigger if not exists topic_parent_update before update of parent_id,project_id on topic
when new.parent_id is not null and (
  new.parent_id = new.id
  or not exists(select 1 from topic where id=new.parent_id)
  or (select project_id from topic where id=new.parent_id) is not new.project_id
) begin
  select raise(abort, 'topic parent');
end;
