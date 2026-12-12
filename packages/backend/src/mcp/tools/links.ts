import {
  linkInput,
  linkMemories,
  mergeInput,
  mergeMemories,
  unlinkInput,
  unlinkMemories,
} from "../../ops/links.js";
import { defineTool, type ToolDef } from "../tools.js";
import { archivedMemoriesNote } from "./notes.js";

export const linkTools: ToolDef[] = [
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
      "Connect two memories as related, superseding, derived from, or conflicting. Use it when a relationship would help a later reader. supersedes: the old memory drops out of search and briefings but stays in history; it comes back if the newer one is archived or the link is removed. conflicts_with (either order): two memories claim different things and you cannot tell which is right. Search and the briefing show both: tell the user and ask which is right, never pick silently. Then link the winner with supersedes, or memory_unlink if they do not conflict.",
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
