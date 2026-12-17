import {
  linkInput,
  linkMemories,
  mergeInput,
  mergeMemories,
  unlinkInput,
  unlinkMemories,
} from "../../ops/links.js";
import { reviewConflict, reviewInput } from "../../ops/reviews.js";
import { defineTool, type ToolDef } from "../tools.js";
import { archivedMemoriesNote } from "./notes.js";

export const linkTools: ToolDef[] = [
  defineTool({
    name: "memory_review",
    title: "Record the user's conflict decision",
    description:
      "Read both claims with memory_get, show the user both sources and claims and ask before relying on either. Only after their explicit decision, record their reason. confirm leaves a dispute open, context keeps both, dismiss rejects a false alarm, replace marks the other as superseded, merge combines and archives the other. Never pick by age or score. If unsure leave open.",
    input: reviewInput,
    op: reviewConflict,
    writes: true,
  }),
  defineTool({
    name: "memory_merge",
    title: "Merge two memories",
    description:
      "Use this when you notice two memories say the same thing. It keeps one, optionally with a rewritten body, and archives the other with a link between them; both histories stay.",
    input: mergeInput,
    op: mergeMemories,
    writes: true,
  }),
  defineTool({
    name: "memory_link",
    title: "Link two memories",
    description:
      "Connect a memory to another memory, session, document, handoff, skill or attachment. supersedes: the old memory leaves search and briefings but stays in history, and returns if the newer one is archived or the link removed. conflicts_with (either order): two claims disagree and you cannot tell which is right; tell the user and ask, never pick silently, then use memory_review or link the winner with supersedes. depends_on: the memory relies on another and is flagged when that one evolves. supports: evidence for the memory. Linking again records the target's current version.",
    input: linkInput,
    op: linkMemories,
    writes: true,
    note: (store, input) => archivedMemoriesNote(store, [input.from, input.to]),
  }),
  defineTool({
    name: "memory_unlink",
    title: "Remove a link",
    description:
      "Remove a link from one memory to another when it was wrong or no longer holds. Pass kind to remove only that kind of link; leave it out to remove every link from one to the other. Both memories stay.",
    input: unlinkInput,
    op: unlinkMemories,
    writes: true,
  }),
];
