-- What each session was told at its start (enhanced memory, phase 2): the exact briefing text and
-- the memory versions it showed, so a later reader can see what an agent knew.
--   source    'hook' (Claude Code's session start) or 'memory_briefing' (the MCP tool)
--   memories  JSON [{"id": "...", "version": n}] for every memory named in the text
create table if not exists session_briefing (
  id          integer primary key autoincrement,
  session_id  text not null,
  at          text not null,
  source      text not null,
  text        text not null,
  memories    text not null
);

create index if not exists session_briefing_session on session_briefing (session_id, id);
