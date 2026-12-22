import { selectedModel } from "../../db/reviews.js";
import { traceHint } from "../../db/trace-rows.js";
import { embedderAvailable } from "../../embed/model.js";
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
  memoryHistoryInput,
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
import { memoryTrace, memoryTraceInput } from "../../ops/trace.js";
import { defineTool, type ToolDef } from "../tools.js";
import { archivedMemoriesNote, archivedProjectNote, notes } from "./notes.js";

// Without the local search model, search and the duplicate check fall back quietly (B-19): say so.
const MEANING_OFF =
  "Search by meaning is off: the search model isn't downloaded, so memory_search matches words only. The user can download it in Memento's Settings.";
const TITLE_ONLY =
  "The near-duplicate check compared titles only, because the search model isn't downloaded: search for the topic first if a similar memory may exist.";

export const memoryTools: ToolDef[] = [
  defineTool({
    name: "memory_briefing",
    title: "Get the memory briefing",
    description:
      "Get what Memento already knows: the user's general memory and, for a project, that project's memory, documents and recent sessions. Pass the project, or the absolute folder you work in as path and Memento finds its project. Call it at the start of every chat or task, before asking the user things they may have said before.",
    input: getBriefingInput,
    op: getBriefing,
    writes: false,
  }),
  defineTool({
    name: "memory_search",
    title: "Search memory",
    description:
      "Search memories, session summaries and documents by words and by meaning (across Vietnamese and English), so a paraphrase finds it too. Use it before saving, and whenever the user refers to something from an earlier chat or session. Ranked hits, each with a type: memory (memory_get), session (session_get) or document (doc_read with project and path). Replaced memories (supersedes) are left out unless include_superseded, each with replacedBy. A hit with conflictsWith disagrees with those memories: tell the user and ask which is right; never pick silently. To list everything, use memory_list.",
    input: searchMemoryInput,
    op: searchMemory,
    writes: false,
  }),
  defineTool({
    name: "memory_list",
    title: "List memories",
    description:
      "List memories page by page, newest change first or by title, without a search query: use it when the user asks to see all their memories, everything in a project or in general memory, what changed since a date, or what is pinned or archived. Filter by project, general, kinds, pinned, source, archived and dates. Rows carry a snippet; pass include_body for full text, or ids to read several memories at once. Returns total, nextOffset and a page of memories: pass nextOffset as offset for the next page.",
    input: browseMemoriesInput,
    op: browseMemories,
    writes: false,
  }),
  defineTool({
    name: "memory_stats",
    title: "Count what Memento holds",
    description:
      "Count what Memento holds: memories by kind and by who saved them, pinned, archived and general ones, sessions by client and how many still lack a summary, and each project's memories, sessions and documents. Use it when the user asks how much Memento knows, or before a clean-up.",
    input: keplerStatsInput,
    op: keplerStats,
    writes: false,
    note: (store) => (embedderAvailable(store.dataDir) ? undefined : MEANING_OFF),
  }),
  defineTool({
    name: "memory_get",
    title: "Read a memory",
    description:
      "Read one memory in full, with its links, after a search or briefing gave you its id. Use it when a title or snippet is not enough to answer.",
    input: idInput,
    op: getMemoryDetail,
    writes: false,
    // At most one line, and only when there is more than memory_get shows.
    note: (store, input) => traceHint(store.db, input.id),
  }),
  defineTool({
    name: "memory_save",
    title: "Save a memory",
    description:
      "Save one thing worth remembering across sessions and clients: a fact about the user, a preference, a decision and why, or the outcome of a task. One idea per memory. Pass topic as a short subject hint, ideally an existing name from topic_list: Memento files the memory under a matching topic or leaves it loose, never creates one, and says which in the result. Search first; if a near-duplicate exists the result says so, and you can pass force to save anyway. Optionally pass references for evidence: memories, documents, PRs, commits, files or links.",
    input: saveMemoryInput,
    op: saveMemory,
    writes: true,
    note: (store, _input, result) =>
      result.status === "saved"
        ? notes(
            embedderAvailable(store.dataDir) ? undefined : TITLE_ONLY,
            archivedProjectNote(store, result.memory.projectId),
            selectedModel(store.db) === "off"
              ? undefined
              : "Conflict checks run later. Check memory_get before relying on a disputed claim.",
          )
        : selectedModel(store.db) === "off"
          ? undefined
          : "Similar wording can still disagree. Compare both claims before editing. If distinct, preserve both with force.",
  }),
  defineTool({
    name: "memory_update",
    title: "Update a memory",
    description:
      "Change a memory's title, body, kind or project. Same question, better wording: a revision (the default). Same question, new answer (a decision changed, the product moved on, a reversal): pass change evolution with a reason. A different question: save a new memory. Two memories answering one question: memory_merge. A newer independent memory replacing an older one: memory_link supersedes. One memory split in two: a new memory linked derived_from. Preserve conflicting claims until the user decides. Earlier versions stay in history.",
    input: updateMemoryInput,
    op: updateMemory,
    writes: true,
    note: (store, _input, result) =>
      notes(
        archivedMemoriesNote(store, [result.id]),
        archivedProjectNote(store, result.projectId),
        selectedModel(store.db) === "off"
          ? undefined
          : "Conflict checks run in the background. Check memory_get for later warnings.",
      ),
  }),
  defineTool({
    name: "memory_update_many",
    title: "Change many memories at once",
    description:
      "Apply one change to several memories in one step: move them to a project or to general memory, pin or unpin them, change their kind, or archive or restore them. Use it for clean-ups the user asks for, after finding the ids with memory_list or memory_search. Each memory keeps its own history; if any id is wrong, nothing changes.",
    input: updateMemoriesInput,
    op: updateMemories,
    writes: true,
    // Archiving them is what was asked: no note then.
    note: (store, input, result) =>
      input.archived === true
        ? undefined
        : archivedMemoriesNote(
            store,
            result.memories.map((m) => m.id),
          ),
  }),
  defineTool({
    name: "memory_forget",
    title: "Archive a memory",
    description:
      "Archive a memory the user says is wrong, obsolete or should be forgotten, or a failed approach whose reason no longer applies, for example after an upgrade fixed it: pass that as the reason. It leaves searches and briefings but can be restored; permanent deletion is only possible in the app.",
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
      "List the earlier versions of a memory with who changed it and when. Use it to see why a memory reads as it does before changing it or restoring a version. Pass change evolution to see only the versions where the answer changed, and offset and limit to page.",
    input: memoryHistoryInput,
    op: memoryHistory,
    writes: false,
  }),
  defineTool({
    name: "memory_trace",
    title: "Trace a memory",
    description:
      "See how a memory came to be: its evolutions (versions where the answer changed, with reasons), the references it rests on with their state when recorded and now, and the sessions and skills behind its versions. Pass at_version to rebuild what it said and cited then. Use it when memory_get notes there is more, or before relying on a memory whose dependency changed: that reference carries dependencyChanged.",
    input: memoryTraceInput,
    op: memoryTrace,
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
    note: (store, _input, result) =>
      notes(
        archivedMemoriesNote(store, [result.id]),
        archivedProjectNote(store, result.projectId),
        selectedModel(store.db) === "off"
          ? undefined
          : "Conflict checks run in the background. Check memory_get for later warnings.",
      ),
  }),
];
