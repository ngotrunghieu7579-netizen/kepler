import { knowledge, knowledgeInput } from "../../ops/knowledge.js";
import { defineTool } from "../tools.js";

export const knowledgeTool = defineTool({
  name: "knowledge_get",
  title: "Read consolidated project knowledge",
  description:
    "Read sections, cited statements, a dated timeline, history, reviews, impacts and proposed subjects from local memory versions. Check memory_get and memory_trace before acting. Never resolve a conflict yourself. Use topic_edit for organization and memory_save or memory_update for source changes. Use subject for a focused digest, statementOffset for more statements and briefOffset for more subject summaries. Page lists and suggestion sources with offset and limit. Check scan.partial. Suggested links need user confirmation before memory_link with expected versions.",
  input: knowledgeInput,
  writes: false,
  op: knowledge,
});
