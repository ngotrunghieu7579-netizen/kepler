import {
  linkInput,
  linkMemories,
  mergeInput,
  mergeMemories,
  unlinkInput,
  unlinkMemories,
} from "../../ops/links.js";
import { defineTool, type ToolDef } from "../tools.js";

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
      "Connect two memories as related, as one superseding another, or as derived from another. Use it when you see a relationship that would help a later reader follow the thread.",
    input: linkInput,
    op: linkMemories,
    writes: true,
  }),
  defineTool({
    name: "memory_unlink",
    title: "Remove a link",
    description:
      "Remove the link from one memory to another when it was wrong or no longer holds. Both memories stay.",
    input: unlinkInput,
    op: unlinkMemories,
    writes: true,
  }),
];
