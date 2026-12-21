// Codex session files ("rollouts", `rollout-<stamp>-<id>.jsonl`), read as if they were Claude
// Code transcripts. Kepler stores a rollout as it is and maps it line by line on every read, so byte
// offsets (transcript_bytes, summarized_bytes, condense's fromByte) stay offsets into the stored file.
//
// What it relies on, measured on Codex Desktop 0.174 (2026-12-08): a first line of type
// `session_meta`; the conversation in `response_item` lines (`message` with role user or
// assistant, `function_call` / `custom_tool_call` and their `*_output`); `event_msg` lines repeat
// some of it and are ignored. Unknown line and item types are skipped.
import type { Entry } from "./read.js";

export interface CodexSessionMeta {
  /** This thread's id (`session_meta.id`). On a subagent thread `session_id` is its root's id. */
  id?: string;
  cwd?: string;
  /** A thread another Codex thread spawned. */
  subagent: boolean;
  parentSessionId?: string;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** True when the first line of `buf` is a Codex `session_meta` line. */
export function isCodexRollout(buf: Buffer): boolean {
  const nl = buf.indexOf(0x0a);
  const head = buf.toString("utf8", 0, nl === -1 ? Math.min(buf.length, 65_536) : nl).trim();
  if (!head.startsWith("{")) return false;
  try {
    return obj(JSON.parse(head)).type === "session_meta";
  } catch {
    return false;
  }
}

/** What the `session_meta` line says, or undefined when `e` is not one. */
export function codexMetaOf(e: Entry): CodexSessionMeta | undefined {
  if (e.type !== "session_meta") return undefined;
  const p = obj(e.payload);
  const meta: CodexSessionMeta = { subagent: "subagent" in obj(p.source) };
  const id = str(p.id) ?? str(p.session_id);
  if (id) meta.id = id;
  const spawn = obj(obj(obj(p.source).subagent).thread_spawn);
  const parent =
    str(spawn.parent_thread_id) ??
    str(p.parent_thread_id) ??
    (meta.subagent ? str(p.session_id) : undefined);
  if (parent && parent !== id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(parent))
    meta.parentSessionId = parent;
  const cwd = str(p.cwd);
  if (cwd) meta.cwd = cwd;
  return meta;
}

/**
 * Text Codex puts in a user message that the person did not type: the environment block, AGENTS.md
 * and other instructions, replies to its own question cards. All of them are one tagged block.
 */
function isInjected(text: string): boolean {
  const t = text.trim();
  if (t.startsWith("# AGENTS.md instructions")) return true;
  return /^<([a-z_]+)[\s>][\s\S]*<\/\1>$/.test(t);
}

/** The text blocks of a message's content (`input_text` / `output_text`). */
function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const block of content) {
    const b = obj(block);
    if ((b.type === "input_text" || b.type === "output_text" || b.type === "text") && str(b.text))
      out.push(b.text as string);
  }
  return out;
}

/** A tool call's arguments as an object: parsed JSON, or the raw text under `input`. */
function argsOf(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : { input: raw };
  } catch {
    return { input: raw };
  }
}

/** A tool output: a string, or text blocks. */
function outputOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const o = obj(raw);
  if (typeof o.content === "string") return o.content;
  return textsOf(Array.isArray(raw) ? raw : o.content).join("\n");
}

/**
 * One rollout line as a Claude Code transcript entry (`type` user or assistant, `message.content`
 * blocks, `timestamp`, `cwd`), or null for lines that carry no conversation. `cwd` comes from the
 * session's meta line, which the caller passes when it has read it.
 */
export function codexEntryToClaude(e: Entry, cwd?: string): Entry | null {
  if (e.type !== "response_item") return null;
  const p = obj(e.payload);
  const timestamp = str(e.timestamp);
  const entry = (type: "user" | "assistant", content: unknown[]): Entry => ({
    type,
    ...(timestamp ? { timestamp } : {}),
    ...(cwd ? { cwd } : {}),
    message: { role: type, content },
  });

  if (p.type === "message") {
    if (p.role !== "user" && p.role !== "assistant") return null; // developer and system text
    let texts = textsOf(p.content);
    if (p.role === "user") texts = texts.filter((t) => !isInjected(t));
    texts = texts.filter((t) => t.trim() !== "");
    if (texts.length === 0) return null;
    return entry(
      p.role,
      texts.map((text) => ({ type: "text", text })),
    );
  }
  if (p.type === "function_call" || p.type === "custom_tool_call") {
    const name = str(p.name);
    if (!name) return null;
    // The call id pairs the call with its output, as Claude Code's tool_use id does.
    const id = str(p.call_id);
    return entry("assistant", [
      {
        type: "tool_use",
        ...(id ? { id } : {}),
        name,
        input: argsOf(p.type === "function_call" ? p.arguments : p.input),
      },
    ]);
  }
  if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
    const id = str(p.call_id);
    return entry("user", [
      { type: "tool_result", ...(id ? { tool_use_id: id } : {}), content: outputOf(p.output) },
    ]);
  }
  return null; // reasoning, additional_tools, agent_message between threads, and unknown items
}

/**
 * True for a thread Codex made by importing another agent's session (its turns are
 * `external-import-turn-<n>`): Codex Desktop imports Claude Code sessions, which Kepler already
 * holds as Claude Code sessions.
 */
export function isCodexImport(entries: Entry[]): boolean {
  return entries.some((e) => str(obj(e.payload).turn_id)?.startsWith("external-import") === true);
}
