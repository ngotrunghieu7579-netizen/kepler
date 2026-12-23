import { z } from "zod";
import type { Caller } from "../types.js";

const key = z.string().trim().min(1).max(256);
const note = z.string().trim().min(1).max(16000);
const notes = z.array(note).max(200);
const refs = z.array(key).max(200);
export const status = z.enum(["draft", "open", "in_progress", "completed", "archived"]);
export const fields = z.strictObject({
  title: z.string().trim().min(1).max(240),
  description: note.optional(),
  objective: note.optional(),
  continuation_prompt: z
    .string()
    .trim()
    .min(1)
    .max(1200)
    .optional()
    .describe(
      "Clipboard-ready context for the next agent, about 60–100 words. Memento adds the ID and MCP steps. Omit secrets and private details.",
    ),
  requirements: notes.optional(),
  summary: note.optional(),
  tasks: z
    .array(
      z.strictObject({
        id: key.optional().describe("Stable task ID. Keep it when editing or completing the task."),
        text: note,
        done: z.boolean().default(false),
        details: note
          .optional()
          .describe(
            "Explain why this matters and how to proceed. For code, name the relevant file, function or command. Record what changed on completed tasks.",
          ),
        verify: note
          .optional()
          .describe(
            "How to check the result and what success looks like. Distinguish expected behavior from what was actually tested.",
          ),
      }),
    )
    .max(300)
    .default([]),
  next_steps: notes.optional(),
  decisions: z
    .array(z.strictObject({ decision: note, reason: note.optional() }))
    .max(200)
    .optional(),
  blockers: notes.optional(),
  errors: notes.optional(),
  questions: notes.optional(),
  environment: note.optional(),
  dependencies: notes.optional(),
  files: z
    .array(
      z.strictObject({
        path: note,
        change: z.enum(["created", "modified", "deleted"]),
        description: note.optional(),
      }),
    )
    .max(500)
    .optional(),
  repository: note.optional(),
  branch: note.optional(),
  commits: notes.optional(),
  pull_requests: notes.optional(),
  tests: z
    .array(
      z.strictObject({
        name: note,
        result: z.enum(["passed", "failed", "skipped", "unverified"]),
        details: note.optional(),
      }),
    )
    .max(300)
    .optional(),
  unverified: notes.optional(),
  memories: refs.optional(),
  required_skills: refs.optional(),
  used_skills: refs.optional(),
  links: notes.optional(),
});
const scope = { project: key.optional(), general: z.literal(true).optional() };
const actor = { agent: key.optional(), platform: key.optional(), session_id: key.optional() };
const version = z.number().int().positive();
const parent = { parent_id: key.optional(), parent_expected_version: version.optional() };
const pagination = {
  limit: version.max(100).default(20),
  offset: z.number().int().nonnegative().default(0),
};
export const target = z.strictObject({ id: key });
export const edit = target.extend({
  ...actor,
  expected_version: version,
  claim_token: key.optional(),
});
export const schemas = {
  create: fields.extend({
    ...scope,
    ...actor,
    ...parent,
    claim_token: key.optional(),
    status: z.enum(["draft", "open"]).default("open"),
    schema_version: z.literal(1).optional(),
  }),
  list: z.strictObject({
    ...scope,
    ...pagination,
    status: status.optional(),
    query: key.optional(),
    sort: z.enum(["updated", "created", "title"]).default("updated"),
    eligible: z.boolean().optional(),
  }),
  get: target,
  history: target.extend({ ...pagination, revision: version.optional() }),
  claim: edit.extend({ takeover: z.boolean().optional() }),
  update: edit.extend({
    patch: fields.partial().extend({
      tasks: fields.shape.tasks.removeDefault().optional(),
      continuation_prompt: fields.shape.continuation_prompt
        .nullable()
        .describe("Replace the next agent's note, pass null to clear it, or omit to preserve it."),
    }),
    publish: z.boolean().optional(),
    parent_expected_version: version.optional(),
  }),
  release: edit,
  complete: edit,
  archive: edit,
};
export type Work = z.output<typeof fields>;
export type Identity = {
  agent: string;
  platform: string;
  session_id?: string;
  client: string;
  connection: string;
};
export type Summary = {
  id: string;
  project_id: string | null;
  status: z.infer<typeof status>;
  title: string;
  origin: Identity;
  created_at: string;
  updated_at: string;
  revision: number;
  parent_id: string | null;
  successor_id: string | null;
  claimant: Identity | null;
  claimed_at: string | null;
  activity_at: string | null;
  takeover_available_at: string | null;
  done: number;
  total: number;
  attachment_count: number;
};
export type Resource = {
  id: string;
  type: "memory" | "skill";
  stamp: string;
  state: "current" | "changed" | "unavailable" | "archived";
  name?: string;
};
export type RecheckMemory = {
  id: string;
  title: string;
  /** On a disagreement: who saved it, and in which session when known. */
  saved_by?: Caller;
  session?: { id: string; title: string };
};
export type RecheckItem = {
  cause: "disagreement" | "replaced" | "changed" | "archived";
  /** The whole item in one plain sentence. The app and agents show the same words. */
  text: string;
  /** The memories affected. One that this connection cannot read is left out. */
  memories: RecheckMemory[];
  /** What replaced them, or the changed memory they depend on. */
  by?: RecheckMemory;
};
/** What may no longer hold in a handoff. Worked out on read (recheck.ts), never saved. */
export type Recheck = { instruction: string; items: RecheckItem[] };
export type Detail = Summary &
  Work & {
    schema_version: 1;
    resources: Resource[];
    attachment_ids: string[];
    proposed_parent?: string;
  };
export type Receipt = Pick<Summary, "id" | "status" | "revision"> & {
  claim_token?: string;
  archived_parent_id?: string;
};
export type EventRow = { revision: number; at: string; event: string; actor: Identity };
export type Page<T> = { items: T[]; total: number; next_offset: number | null };
export type Inputs = { [K in keyof typeof schemas]: z.input<(typeof schemas)[K]> };
