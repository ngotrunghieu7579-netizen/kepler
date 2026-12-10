// How a tool is defined and registered. Each tool names one op from ops/ and the input schema
// the op already parses with, so the MCP server and the app run the same code (blueprint §2.1).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NewerSchemaError, type Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import type { Caller } from "../types.js";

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
}

export function defineTool<T extends z.ZodObject>(def: {
  name: string;
  title: string;
  description: string;
  input: T;
  op: (store: Store, caller: Caller, input: z.input<T>) => unknown;
  writes: boolean;
}): ToolDef {
  return def;
}

function errorText(error: unknown): string {
  if (error instanceof KeplerError || error instanceof NewerSchemaError) return error.message;
  if (error instanceof z.ZodError) {
    const issues = error.issues.map((i) =>
      i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message,
    );
    return `Invalid input: ${issues.join("; ")}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function registerTools(
  server: McpServer,
  store: Store,
  caller: () => Caller,
  defs: ToolDef[],
  onWrite: () => void,
): void {
  for (const def of defs) {
    server.registerTool(
      def.name,
      { title: def.title, description: def.description, inputSchema: def.input.shape },
      async (input: unknown) => {
        try {
          const result = await def.op(store, caller(), input);
          if (def.writes) {
            try {
              onWrite(); // the write is committed; a failed worker start must not fail the call
            } catch {}
          }
          const text =
            result === undefined
              ? "OK"
              : typeof result === "string"
                ? result
                : JSON.stringify(result, null, 2);
          return { content: [{ type: "text" as const, text }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text" as const, text: errorText(error) }] };
        }
      },
    );
  }
}
