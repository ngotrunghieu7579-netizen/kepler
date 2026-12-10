import { getBriefing, getBriefingInput } from "../../ops/briefing.js";
import { keplerStats, keplerStatsInput } from "../../ops/counts.js";
import {
  browseMemories,
  browseMemoriesInput,
  forgetInput,
  forgetMemory,
  getMemoryDetail,
  idInput,
  memoryHistory,
  restoreMemory,
  restoreMemoryVersion,
  restoreVersionInput,
  saveMemory,
  saveMemoryInput,
  updateMemories,
  updateMemoriesInput,
  updateMemory,
  updateMemoryInput,
} from "../../ops/memory.js";
import { searchMemory, searchMemoryInput } from "../../ops/search.js";
import { defineTool, type ToolDef } from "../tools.js";

export const memoryTools: ToolDef[] = [
  defineTool({
    name: "memory_briefing",
    title: "Get the memory briefing",
    description:
      "Get what Kepler already knows: the user's general memory and, for a project, that project's memory, documents and recent sessions. Pass the project, or the absolute folder you work in as path and Kepler finds its project. Call it at the start of a chat or task, before asking the user things they may have said before.",
    input: getBriefingInput,
    op: getBriefing,
    writes: false,
  }),
  defineTool({
    name: "memory_search",
    title: "Search memory",
    description:
      "Search memories, session summaries and documents by words and by meaning (across Vietnamese and English), so a paraphrase finds it too. Use it before saving, and whenever the user refers to something from an earlier chat or session. Returns ranked hits, each with a type: memory (read it with memory_get), session (session_get) or document (doc_read with its project and path). To list everything rather than find something, use memory_list.",
    input: searchMemoryInput,
    op: searchMemory,
    writes: false,
  }),
  defineTool({
    name: "memory_list",
    title: "List memories",
    description:
      "List memories page by page, newest change first or by title, without a search query: use it when the user asks to see all their memories, everything in a project or in general memory, what changed since a date, or what is pinned or archived. Filter by project, general, kinds, pinned, source, archived and dates. Rows carry a snippet; pass include_body for full text, or ids to read several memories at once. Follow next_offset for the next page.",
    input: browseMemoriesInput,
    op: browseMemories,
    writes: false,
  }),
  defineTool({
    name: "memory_stats",
    title: "Count what Kepler holds",
    description:
      "Count what Kepler holds: memories by kind and by who saved them, pinned, archived and general ones, sessions by client and how many still lack a summary, and each project's memories, sessions and documents. Use it when the user asks how much Kepler knows, or before a clean-up.",
    input: keplerStatsInput,
    op: keplerStats,
    writes: false,
  }),
  defineTool({
    name: "memory_get",
    title: "Read a memory",
    description:
      "Read one memory in full, with its links, after a search or briefing gave you its id. Use it when a title or snippet is not enough to answer.",
    input: idInput,
    op: getMemoryDetail,
    writes: false,
  }),
  defineTool({
    name: "memory_save",
    title: "Save a memory",
    description:
      "Save one thing worth remembering across sessions and clients: a fact about the user, a preference, a decision and why, or the outcome of a task. One idea per memory. Search first; if a near-duplicate exists the result says so, and you can pass force to save anyway.",
    input: saveMemoryInput,
    op: saveMemory,
    writes: true,
  }),
  defineTool({
    name: "memory_update",
    title: "Update a memory",
    description:
      "Change a memory's title, body, kind or project when it is out of date or wrong. Prefer this to saving a duplicate; the earlier version stays in its history.",
    input: updateMemoryInput,
    op: updateMemory,
    writes: true,
  }),
  defineTool({
    name: "memory_update_many",
    title: "Change many memories at once",
    description:
      "Apply one change to several memories in one step: move them to a project or to general memory, pin or unpin them, change their kind, or archive or restore them. Use it for clean-ups the user asks for, after finding the ids with memory_list or memory_search. Each memory keeps its own history; if any id is wrong, nothing changes.",
    input: updateMemoriesInput,
    op: updateMemories,
    writes: true,
  }),
  defineTool({
    name: "memory_forget",
    title: "Archive a memory",
    description:
      "Archive a memory the user says is wrong, obsolete or should be forgotten. It leaves searches and briefings but can be restored; permanent deletion is only possible in the app.",
    input: forgetInput,
    op: forgetMemory,
    writes: true,
  }),
  defineTool({
    name: "memory_restore",
    title: "Restore an archived memory",
    description:
      "Bring an archived memory back into searches and briefings, for example when the user changes their mind or it was archived by mistake.",
    input: idInput,
    op: restoreMemory,
    writes: true,
  }),
  defineTool({
    name: "memory_history",
    title: "Show a memory's history",
    description:
      "List the earlier versions of a memory with who changed it and when. Use it to see why a memory reads as it does before changing it or restoring a version.",
    input: idInput,
    op: memoryHistory,
    writes: false,
  }),
  defineTool({
    name: "memory_restore_version",
    title: "Restore an earlier version",
    description:
      "Put a memory back to one of its earlier versions, found with memory_history. The current text is kept in the history, so nothing is lost.",
    input: restoreVersionInput,
    op: restoreMemoryVersion,
    writes: true,
  }),
];
