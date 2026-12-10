import {
  archiveSession,
  getSession,
  getSessionInput,
  idInput,
  listSessions,
  listSessionsInput,
  restoreSession,
  saveSessionSummary,
  saveSessionSummaryInput,
  updateSession,
  updateSessionInput,
} from "../../ops/sessions.js";
import { defineTool, type ToolDef } from "../tools.js";

export const sessionTools: ToolDef[] = [
  defineTool({
    name: "session_save_summary",
    title: "Save a session summary",
    description:
      "In Claude Desktop, call this before a long chat ends to record what was discussed, decided and left open, so Claude Code and later chats can pick it up. Call once per chat; it creates a new session record. To revise it later, call session_update with the returned id. Claude Code and Codex sessions are summarized automatically; do not call it there.",
    input: saveSessionSummaryInput,
    op: saveSessionSummary,
    writes: true,
  }),
  defineTool({
    name: "session_list",
    title: "List sessions",
    description:
      "List recorded sessions and chats, newest first, with their summaries' titles. Filter by project or general (unfiled), client, unsummarized, and since or until, ISO dates such as 2026-12-01. Page with offset. Use it to find what happened recently or on a given day.",
    input: listSessionsInput,
    op: listSessions,
    writes: false,
  }),
  defineTool({
    name: "session_get",
    title: "Read a session",
    description:
      "Read one session with its summary and the memories saved during it. A session with no summary returns its condensed transcript, 20,000 characters a page (page 1 unless you pass page; a page past the end gives the last page), and a summary is then written in the background, so open it again later. For a session that has a summary, pass include_transcript: true to read the transcript too. Use it when a summary from the briefing or a search is not enough and you need the detail. Claude Desktop chats have no transcript.",
    input: getSessionInput,
    op: getSession,
    // Opening an unsummarized session queues its summary, so the worker is kicked after.
    writes: true,
  }),
  defineTool({
    name: "session_update",
    title: "Update a session",
    description:
      "Correct a session's title or summary, or move it to another project or to general. Use it when the summary is wrong or the session was filed under the wrong project.",
    input: updateSessionInput,
    op: updateSession,
    writes: true,
  }),
  defineTool({
    name: "session_archive",
    title: "Archive a session",
    description:
      "Archive a session the user does not want in searches and briefings. It can be restored; permanent deletion is only possible in the app.",
    input: idInput,
    op: archiveSession,
    writes: true,
  }),
  defineTool({
    name: "session_restore",
    title: "Restore a session",
    description:
      "Bring an archived session back into searches and briefings, for example when it was archived by mistake.",
    input: idInput,
    op: restoreSession,
    writes: true,
  }),
];
