import { editTopic, editTopicInput, listTopics, listTopicsInput } from "../../ops/topics.js";
import { defineTool, type ToolDef } from "../tools.js";

export const topicTools: ToolDef[] = [
  defineTool({
    name: "topic_list",
    title: "List memory topics",
    description:
      "List a project's topics (with old names as aliases, and parentId for a subtopic; none means top level) and active memory titles with assignment ids. Omit project for About me. Unassigned memories have a null topicId and sit in the asteroid belt. A memory's topicId is its home topic; also lists its secondary topics, without a copy. Pass an existing topic's name as memory_save's topic hint. With suggest=true, review groups of at least three loose memories with similar local search vectors and suggest names to the user; only the user creates topics unless they have allowed agents to.",
    input: listTopicsInput,
    op: listTopics,
    writes: false,
  }),
  defineTool({
    name: "topic_edit",
    title: "Organize memory topics",
    description:
      "Organize topics: move memories (no destination: asteroid belt), merge, nest (new or reparent with parentId, null for top level; 5 levels max), remove a section keeping its memories (they and subtopics go to its parent; at top level memories go to the belt), add_secondary/remove_secondary (max 3, no copy), undo by undoId. Use topic_list first. Merge and rename keep old names as aliases. Only authorized agents can create, rename, reparent, merge or remove sections. New needs ids. Reuse names and aliases. Omit project for About me. Memory text and history are kept.",
    input: editTopicInput,
    op: editTopic,
    writes: true,
  }),
];
