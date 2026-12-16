-- Provenance on every memory version (enhanced memory).
--   change       'revision' (a correction or housekeeping change) or 'evolution' (the memory itself moved on).
--                Every version written before this migration is a revision. Enum checked in TypeScript, not here.
--   session_id   the session that contributed this version, or null when unknown.
--   attribution  'automatic' (resolved by Kepler), 'explicit' (named by the caller) or null (no session).
--   tool_use_id  the MCP call's _meta["claudecode/toolUseId"], so a capture pass can confirm the
--                automatic session deterministically. Null for every existing row; nothing writes it yet.
-- Backfill rule: version 1 of a memory that already has a session takes that session as an automatic
-- attribution; later versions stay unknown, because the old schema never recorded who made them.
alter table memory_version add column change text not null default 'revision';
alter table memory_version add column session_id text;
alter table memory_version add column attribution text;
alter table memory_version add column tool_use_id text;

update memory_version
   set session_id = (select m.session_id from memory m where m.id = memory_version.memory_id),
       attribution = 'automatic'
 where version = 1
   and (select m.session_id from memory m where m.id = memory_version.memory_id) is not null;

create index if not exists memory_version_session on memory_version (session_id) where session_id is not null;
create index if not exists memory_version_evolution on memory_version (memory_id, version) where change = 'evolution';
