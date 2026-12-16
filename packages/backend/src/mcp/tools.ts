// How a tool is defined and registered. Each tool names one op from ops/ and the input schema
// the op already parses with, so the MCP server and the app run the same code (blueprint §2.1).
//
// tools/list and tools/call are answered here, not by McpServer.registerTool: the SDK validates
// arguments before a tool runs and answers with "MCP error -32602" and a zod dump. Here the
// arguments are parsed in the handler, and every refusal is one sentence that names the parameter
// (B-7, B-8, B-25, B-32), still against the same zod schema the op parses with.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { NewerSchemaError, type Store } from "../db/open.js";
import { editDistance } from "../db/project-rows.js";
import { KeplerError } from "../errors.js";
import { type CallScope, callScope, runInCallScope } from "../provenance/scope.js";
import type { Caller } from "../types.js";
import { describeFields } from "./tools/handoffs.js";

// biome-ignore lint/suspicious/noExplicitAny: the input type is checked in defineTool, per tool
export type OpFn = (store: Store, caller: Caller, input: any) => unknown;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  op: OpFn;
  /** True when the tool changes the store, so the background worker should be kicked. */
  writes: boolean;
  /**
   * A sentence Claude should read with a successful result, such as "that project is archived".
   * Added to an object result as `note`. Tools only: the app's host calls the op without it.
   */
  // biome-ignore lint/suspicious/noExplicitAny: the input and result types are checked in defineTool
  note?: (store: Store, input: any, result: any) => string | undefined;
}

export function defineTool<T extends z.ZodObject, R>(def: {
  name: string;
  title: string;
  description: string;
  input: T;
  op: (store: Store, caller: Caller, input: z.input<T>) => R;
  writes: boolean;
  note?: (store: Store, input: z.output<T>, result: Awaited<R>) => string | undefined;
}): ToolDef {
  return def;
}

/**
 * What a "changed elsewhere" refusal needs to recover: the version or updatedAt it has now. The
 * op keeps it in `details.current`; the app's window reads it there, Claude reads it in the text.
 */
function recoveryHint(error: KeplerError): string {
  // A message that already names the version to pass needs nothing more.
  if (error.code !== "changed_elsewhere" || /expected_version \d/.test(error.message)) return "";
  const current = (error.details as { current?: unknown } | undefined)?.current;
  if (!current || typeof current !== "object") return "";
  const { version, updatedAt } = current as { version?: unknown; updatedAt?: unknown };
  if (typeof version === "number")
    return ` Its current version is ${version}: read it again with doc_read, then write with that version.`;
  if (typeof updatedAt === "string")
    return ` Its updatedAt is now ${updatedAt}: read it again with memory_get, then update with that value.`;
  return "";
}

/** A parameter's path as Claude writes it: links[0].to. */
function pathText(path: readonly PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out ? `.${String(part)}` : String(part);
  }
  return out;
}

const TYPE_WORDS: Record<string, string> = {
  string: "text",
  number: "a number",
  int: "a whole number",
  boolean: "true or false",
  array: "a list",
  object: "an object",
  record: "an object",
};

function inputWord(input: unknown): string {
  if (input === null) return "null";
  if (Array.isArray(input)) return "a list";
  if (typeof input === "number" && !Number.isInteger(input)) return String(input);
  if (typeof input === "string") return `"${input.length > 40 ? `${input.slice(0, 39)}…` : input}"`;
  return TYPE_WORDS[typeof input] ?? typeof input;
}

/** One zod issue as one plain sentence that names the parameter and says what to pass. */
export function issueSentence(issue: z.core.$ZodIssue): string {
  const p = pathText(issue.path);
  const name = p || "The input";
  const input = (issue as { input?: unknown }).input;
  switch (issue.code) {
    case "invalid_type": {
      const want = TYPE_WORDS[issue.expected] ?? issue.expected;
      if (input === undefined) return `${name} is missing: pass ${want}.`;
      return `${name} must be ${want}, not ${inputWord(input)}.`;
    }
    case "too_small": {
      const min = Number(issue.minimum);
      if (issue.origin === "string")
        return min <= 1
          ? `${name} is empty: pass some text.`
          : `${name} is too short: pass at least ${min} characters.`;
      if (issue.origin === "array")
        return `${name} is too short: pass at least ${min} item${min === 1 ? "" : "s"}.`;
      return `${name} is too small: pass ${issue.inclusive === false ? "more than" : "at least"} ${min}.`;
    }
    case "too_big": {
      const max = Number(issue.maximum);
      if (issue.origin === "string")
        return `${name} is too long: pass at most ${max.toLocaleString("en-US")} characters.`;
      if (issue.origin === "array") return `${name} is too long: pass at most ${max} items.`;
      return `${name} is too large: pass ${issue.inclusive === false ? "less than" : "at most"} ${max}.`;
    }
    case "invalid_value":
      return `${name} must be one of ${issue.values.map((v) => String(v)).join(", ")}${
        input === undefined ? "" : `, not ${inputWord(input)}`
      }.`;
    case "unrecognized_keys":
      return `${name} has an unknown field ${issue.keys.map((k) => `"${k}"`).join(", ")}: leave it out.`;
    default: {
      const msg = issue.message.replace(/\.$/, "");
      return p ? `${p} is not valid: ${msg}.` : `${msg}.`;
    }
  }
}

function errorText(error: unknown): string {
  if (error instanceof KeplerError) return error.message + recoveryHint(error);
  if (error instanceof NewerSchemaError) return error.message;
  if (error instanceof z.ZodError) {
    const [first] = error.issues;
    return first ? issueSentence(first) : "The input is not valid.";
  }
  return error instanceof Error ? error.message : String(error);
}

/** The known name within two edits of an unknown one, if exactly one is closest. */
function closest(unknown: string, known: string[]): string | undefined {
  const scored = known
    .map((k) => ({ k, d: editDistance(unknown.toLowerCase(), k.toLowerCase()) }))
    .filter((s) => s.d <= 2)
    .sort((a, b) => a.d - b.d);
  return scored[0]?.k;
}

/** Refuses parameters the tool doesn't take, by name, so a misspelt one is never dropped (B-8). */
function unknownParams(args: Record<string, unknown>, def: ToolDef): string | null {
  const known = Object.keys(def.input.shape);
  const unknown = Object.keys(args).filter((k) => !known.includes(k));
  if (unknown.length === 0) return null;
  const takes = known.length ? `${def.name} takes ${known.join(", ")}` : `${def.name} takes none`;
  if (unknown.length === 1) {
    const [only] = unknown as [string];
    const guess = closest(only, known);
    return guess
      ? `Unknown parameter "${only}": did you mean "${guess}"?`
      : `Unknown parameter "${only}": ${takes}.`;
  }
  return `Unknown parameters ${unknown.map((k) => `"${k}"`).join(", ")}: ${takes}.`;
}

/** A tool as tools/list publishes it: the zod schema in JSON Schema, as McpServer did, but closed. */
function listing(def: ToolDef, strict: boolean) {
  const schema = z.toJSONSchema(def.input, { target: "draft-7", io: "input" }) as Record<
    string,
    unknown
  >;
  if (def.name.startsWith("handoff_")) describeFields(schema);
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    inputSchema: strict ? { ...schema, additionalProperties: false } : schema,
    execution: { taskSupport: "forbidden" as const },
  };
}

type ToolResult = {
  structuredContent?: Record<string, unknown>;
  content: { type: "text"; text: string }[];
  isError?: true;
};
const refusal = (text: string): ToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

/** tools/call with its params unchecked, so a malformed call gets a sentence, not a zod dump. */
const LooseCallRequest = z.object({ method: z.literal("tools/call"), params: z.unknown() });

export interface RegisterOptions {
  /**
   * Refuse unknown parameters (the default). Summarizer mode leaves them out quietly instead: its
   * memory_save drops pinned and force, and a headless run should not stumble on them.
   */
  strict?: boolean;
  /**
   * The provenance scope of one call, built afresh for each: the automatic session and the
   * connection's local-path access. The call's own tool use id is added here, from its `_meta`.
   */
  scope?: () => Omit<CallScope, "toolUseId">;
}

/** Claude Code's id for this tool call, `_meta["claudecode/toolUseId"]`, when it is text. */
function toolUseIdOf(params: { _meta?: unknown }): string | null {
  const meta = params._meta;
  if (!meta || typeof meta !== "object") return null;
  const id = (meta as Record<string, unknown>)["claudecode/toolUseId"];
  return typeof id === "string" && id ? id : null;
}

export function registerTools(
  server: McpServer,
  store: Store,
  caller: () => Caller,
  defs: ToolDef[],
  onWrite: () => void,
  { strict = true, scope = callScope }: RegisterOptions = {},
): void {
  const raw = server.server;
  const byName = new Map(defs.map((d) => [d.name, d]));
  raw.registerCapabilities({ tools: { listChanged: true } });
  raw.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: defs.map((d) => listing(d, strict)),
  }));

  const call = async (params: unknown): Promise<ToolResult> => {
    // A call before initialize is refused: the client and its caller are not known yet (B-31).
    if (!raw.getClientVersion()) {
      throw new McpError(ErrorCode.InvalidRequest, "Send initialize before calling a tool.");
    }
    const p = (params ?? {}) as { name?: unknown; arguments?: unknown; _meta?: unknown };
    if (typeof params !== "object" || params === null || typeof p.name !== "string") {
      return refusal("A tool call needs params with the tool's name and its arguments.");
    }
    const def = byName.get(p.name);
    if (!def) return refusal(`There is no tool named "${p.name}".`);
    const args = p.arguments === undefined ? {} : p.arguments;
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return refusal(
        `The arguments of ${def.name} must be an object of named parameters, not ${inputWord(args)}.`,
      );
    }
    if (strict) {
      const unknown = unknownParams(args as Record<string, unknown>, def);
      if (unknown) return refusal(unknown);
    }
    const handoff = def.name.startsWith("handoff_");
    const parsed = def.input.safeParse(args, { reportInput: true });
    if (!parsed.success)
      return handoff
        ? {
            ...refusal(errorText(parsed.error)),
            structuredContent: { code: "invalid", message: errorText(parsed.error) },
          }
        : refusal(errorText(parsed.error));
    try {
      const who = caller();
      // Only Claude Code's own calls: the summarizer's `claude -p` sends one too, but its
      // transcript is never captured, so its writes could never be confirmed.
      const toolUseId = who === "claude-code" ? toolUseIdOf(p) : null;
      const found = scope();
      // A Claude Code call without a tool id gets no automatic session: only a tool id lets the
      // capture guard check the stamp against the transcript. An explicit session_id still works.
      const callProvenance: CallScope = {
        ...found,
        automaticSession: who === "claude-code" && !toolUseId ? null : found.automaticSession,
        toolUseId,
      };
      let result = await runInCallScope(callProvenance, () => def.op(store, who, parsed.data));
      if (def.writes) {
        try {
          onWrite(); // the write is committed; a failed worker start must not fail the call
        } catch {}
      }
      const note = def.note?.(store, parsed.data, result);
      if (note && result && typeof result === "object" && !Array.isArray(result)) {
        const had = (result as { note?: unknown }).note;
        result = { ...result, note: typeof had === "string" ? `${had} ${note}` : note };
      }
      if (handoff)
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result as Record<string, unknown>,
        };
      const text =
        result === undefined
          ? "OK"
          : typeof result === "string"
            ? result
            : JSON.stringify(result, null, 2);
      return { content: [{ type: "text" as const, text }] };
    } catch (error) {
      if (handoff) {
        const message =
          error instanceof KeplerError ||
          error instanceof z.ZodError ||
          error instanceof NewerSchemaError
            ? errorText(error)
            : "Handoff operation failed. Check local storage and permissions.";
        return {
          ...refusal(message),
          structuredContent: {
            code:
              error instanceof KeplerError
                ? error.code
                : error instanceof z.ZodError
                  ? "invalid"
                  : "failed",
            message,
          },
        };
      }
      return refusal(errorText(error));
    }
  };
  // Protocol's own setRequestHandler: the Server subclass would parse the call with the SDK's
  // strict schema first and answer a malformed one with a zod dump (B-32).
  Protocol.prototype.setRequestHandler.call(raw, LooseCallRequest, (request) =>
    call((request as z.infer<typeof LooseCallRequest>).params),
  );
}
