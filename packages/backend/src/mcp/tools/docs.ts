import {
  deleteDoc,
  docHistory,
  docRefInput,
  editDoc,
  editDocInput,
  listDocs,
  listDocsInput,
  moveDoc,
  moveDocInput,
  readDoc,
  readDocInput,
  restoreDoc,
  restoreDocVersion,
  restoreDocVersionInput,
  writeDoc,
  writeDocInput,
} from "../../ops/docs.js";
import { defineTool, type ToolDef } from "../tools.js";
import { archivedProjectRefNote } from "./notes.js";

export const docTools: ToolDef[] = [
  defineTool({
    name: "doc_list",
    title: "List documents",
    description:
      "List the Markdown documents in a project, optionally within one folder. Use it to see what notes, plans and specs already exist before writing a new one.",
    input: listDocsInput,
    op: listDocs,
    writes: false,
  }),
  defineTool({
    name: "doc_read",
    title: "Read a document",
    description:
      "Read a project document, or one of its earlier versions. Use it when the briefing or a search points to a document and you need its content.",
    input: readDocInput,
    op: readDoc,
    writes: false,
  }),
  defineTool({
    name: "doc_write",
    title: "Write a document",
    description:
      "Create or replace a Markdown document in a project, such as a plan, spec or notes the user wants kept. The path is relative to the project's documents folder and ends in .md; folders are created as needed. The earlier version stays in its history.",
    input: writeDocInput,
    op: writeDoc,
    writes: true,
    note: (store, input) => archivedProjectRefNote(store, input.project),
  }),
  defineTool({
    name: "doc_edit",
    title: "Edit part of a document",
    description:
      "Change part of a project document without sending it whole: each edit replaces an old_text that occurs exactly once with new_text. Prefer it to doc_write for small changes to a long document. Read it first with doc_read; if an old_text is missing or repeated, nothing is saved. The earlier version stays in its history.",
    input: editDocInput,
    op: editDoc,
    writes: true,
  }),
  defineTool({
    name: "doc_move",
    title: "Move or rename a document",
    description:
      "Move or rename a document within a project when the user asks to reorganize. Its history moves with it.",
    input: moveDocInput,
    op: moveDoc,
    writes: true,
  }),
  defineTool({
    name: "doc_delete",
    title: "Delete a document",
    description:
      "Delete a document the user no longer wants. It goes to the project's recycle folder and can be restored; permanent deletion is app-only.",
    input: docRefInput,
    op: deleteDoc,
    writes: true,
  }),
  defineTool({
    name: "doc_restore",
    title: "Restore a deleted document",
    description:
      "Bring a document back from the recycle folder, for example when it was deleted by mistake.",
    input: docRefInput,
    op: restoreDoc,
    writes: true,
  }),
  defineTool({
    name: "doc_history",
    title: "Show a document's history",
    description:
      "List the earlier versions of a document with who changed it and when. Use it before restoring a version or when the user asks what changed.",
    input: docRefInput,
    op: docHistory,
    writes: false,
  }),
  defineTool({
    name: "doc_restore_version",
    title: "Restore an earlier document version",
    description:
      "Put a document back to one of its earlier versions, found with doc_history. The current text is kept in the history, so nothing is lost.",
    input: restoreDocVersionInput,
    op: restoreDocVersion,
    writes: true,
  }),
];
