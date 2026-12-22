// The four tools of summarizer mode (decision 12: the summarizer only adds). The session id
// comes from the server's environment, never from the model, so every write lands on that session.
import type { z } from "zod";
import { KeplerError } from "../../errors.js";
import { linkInput, linkMemories } from "../../ops/links.js";
import { saveMemory, saveMemoryInput } from "../../ops/memory.js";
import { searchMemory, searchMemoryInput } from "../../ops/search.js";
import { writeSessionSummary, writeSessionSummaryInput } from "../../ops/sessions.js";
import { defineTool, type ToolDef } from "../tools.js";

/** What the model sees for memory_save: no session (it is bound), no pinning, no forcing past a duplicate, no failed approaches (issue #60: never recorded automatically). */
const boundSaveInput = saveMemoryInput.omit({
  pinned: true,
  force: true,
  session_id: true,
  references: true,
  failed: true,
});

const summaryInput = writeSessionSummaryInput.omit({ sessionId: true });

export function summarizerTools(sessionId: string): ToolDef[] {
  /** Every tool first checks that the bound session exists, so a bad id fails loudly and writes nothing. */
  const guarded = (op: ToolDef["op"]): ToolDef["op"] => {
    return (store, caller, input) => {
      const found = store.db.prepare("select 1 from session where id = ?").get(sessionId);
      if (!found) {
        throw new KeplerError(
          "not_found",
          `The session this run is bound to (${sessionId}) does not exist, so nothing was written.`,
        );
      }
      return op(store, caller, input);
    };
  };

  return [
    defineTool({
      name: "memory_search",
      title: "Search memory",
      description:
        "Search saved memories by words and meaning. Call it before every memory_save, with the main words of the fact, to see whether it is already saved. Returns ranked hits with ids.",
      input: searchMemoryInput,
      op: guarded(searchMemory),
      writes: false,
    }),
    defineTool({
      name: "memory_save",
      title: "Save a memory",
      description:
        "Save one lasting fact about the user, a preference, or a decision with its reason. One idea per call. Do not save passing details, task steps or things only true for this chat. Search first. On a duplicate, compare the claims. Skip identical content. Preserve a conflicting claim under a distinct title and never decide which wins. Kinds: fact, preference, decision, event, note. A decision belongs to the session's project unless you pass project.",
      input: boundSaveInput,
      op: guarded((store, caller, input) =>
        // Whatever arrives, the summarizer never pins, never forces past a duplicate and never
        // marks a failed approach.
        saveMemory(
          store,
          caller,
          {
            ...(input as z.input<typeof boundSaveInput>),
            pinned: false,
            force: false,
            failed: undefined,
          },
          { boundSessionId: sessionId },
        ),
      ),
      writes: true,
    }),
    defineTool({
      name: "memory_link",
      title: "Link two memories",
      description:
        "Link memory from to memory to. Never decide that a claim replaces another. If supersedes is refused, leave both claims intact. Use conflicts_with when a new memory disagrees with an existing one and the transcript does not say which is right; do not use supersedes then. Use related for two memories on the same topic. Never use it to change a memory.",
      input: linkInput,
      op: guarded(linkMemories),
      writes: true,
    }),
    defineTool({
      name: "session_write_summary",
      title: "Write the session summary",
      description:
        "Write the summary of this session: a short title, and a summary of what was discussed, decided and left open. Call it exactly once, first, before you save any memories. A second call replaces the summary text and keeps the old one in history.",
      input: summaryInput,
      op: guarded((store, caller, input) =>
        writeSessionSummary(store, caller, {
          ...(input as z.input<typeof summaryInput>),
          sessionId,
        }),
      ),
      writes: true,
    }),
  ];
}
