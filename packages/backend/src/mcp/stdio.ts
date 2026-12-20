// `kepler mcp`: the MCP server over stdio. Nothing but the protocol may be written to stdout.
import process from "node:process";
import type { Readable, Writable } from "node:stream";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { type JSONRPCMessage, JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { openStore } from "../db/open.js";
import { kickWorkerIfRunnable } from "../jobs/kick.js";
import { createMcpServer } from "./server.js";

/** The longest message read, in bytes. A longer line is skipped and answered with an error. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** How much of a skipped line's start and end is kept, to find its id. */
const EDGE_BYTES = 4096;
export const TOO_LONG =
  "The message was larger than 8 MB, so Memento did not read it. Send less at once, for example a shorter body or a document in parts.";

/** The id of a JSON-RPC request from the start or end of its line, or null when it can't be told. */
function idOf(head: string, tail: string): string | number | null {
  const value = String.raw`(-?\d+|"(?:[^"\\]|\\.)*")`;
  const found =
    new RegExp(String.raw`"id"\s*:\s*${value}\s*\}\s*$`).exec(tail) ??
    new RegExp(String.raw`^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*${value}`).exec(
      head,
    );
  if (!found?.[1]) return null;
  try {
    return JSON.parse(found[1]) as string | number;
  } catch {
    return null;
  }
}

/**
 * The SDK's stdio transport closes itself when a line passes 10 MB, and the process then ends
 * with exit code 0 and no reply (B-1). This one splits lines itself, skips a line over
 * MAX_LINE_BYTES up to its newline, answers it with an error, and goes on reading.
 */
export class LineTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onerror?: (error: Error) => void;
  onclose?: () => void;

  private parts: Buffer[] = [];
  private size = 0;
  /** Set while the rest of an oversized line is being skipped. */
  private skipping: { head: Buffer; tail: Buffer } | null = null;

  constructor(
    private readonly input: Readable = process.stdin,
    private readonly output: Writable = process.stdout,
  ) {}

  private readonly ondata = (chunk: Buffer): void => {
    let rest = chunk;
    while (rest.length > 0) {
      const nl = rest.indexOf(10);
      const piece = nl === -1 ? rest : rest.subarray(0, nl);
      rest = nl === -1 ? Buffer.alloc(0) : rest.subarray(nl + 1);
      if (this.skipping) {
        const tail = Buffer.concat([this.skipping.tail, piece]);
        this.skipping.tail = tail.subarray(Math.max(0, tail.length - EDGE_BYTES));
      } else if (this.size + piece.length > MAX_LINE_BYTES) {
        const all = Buffer.concat([...this.parts, piece.subarray(0, EDGE_BYTES)]);
        this.skipping = {
          head: all.subarray(0, EDGE_BYTES),
          tail: piece.subarray(Math.max(0, piece.length - EDGE_BYTES)),
        };
        this.parts = [];
        this.size = 0;
      } else {
        this.parts.push(piece);
        this.size += piece.length;
      }
      if (nl !== -1) this.endLine();
    }
  };

  private readonly onstreamerror = (error: Error): void => {
    this.onerror?.(error);
  };

  private endLine(): void {
    if (this.skipping) {
      const { head, tail } = this.skipping;
      this.skipping = null;
      this.onerror?.(new Error(TOO_LONG));
      void this.send({
        jsonrpc: "2.0",
        id: idOf(head.toString("utf8"), tail.toString("utf8")),
        error: { code: -32600, message: TOO_LONG },
      } as unknown as JSONRPCMessage);
      return;
    }
    const line = Buffer.concat(this.parts).toString("utf8").replace(/\r$/, "");
    this.parts = [];
    this.size = 0;
    if (line.trim() === "") return;
    let message: JSONRPCMessage;
    try {
      message = JSONRPCMessageSchema.parse(JSON.parse(line));
    } catch (error) {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.onmessage?.(message);
  }

  async start(): Promise<void> {
    this.input.on("data", this.ondata);
    this.input.on("error", this.onstreamerror);
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve) => {
      if (this.output.write(`${JSON.stringify(message)}\n`)) resolve();
      else this.output.once("drain", resolve);
    });
  }

  async close(): Promise<void> {
    this.input.off("data", this.ondata);
    this.input.off("error", this.onstreamerror);
    if (this.input.listenerCount("data") === 0) this.input.pause();
    this.parts = [];
    this.size = 0;
    this.skipping = null;
    this.onclose?.();
  }
}

/** One line on stderr: stdout carries only the protocol. */
function logError(what: string, error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  process.stderr.write(`kepler mcp: ${what}: ${text}\n`);
}

export async function serveStdio(): Promise<void> {
  const store = openStore();
  const server = createMcpServer({
    store,
    kickWorker: () => kickWorkerIfRunnable(store, process.argv[1] as string),
  });
  let ending = false;
  const close = (code = 0) => {
    ending = true;
    try {
      store.close();
    } catch {}
    process.exit(code);
  };
  process.stdin.on("end", () => close(0));
  process.on("SIGINT", () => close(0));
  process.on("SIGTERM", () => close(0));
  // Anything fatal says so on stderr and ends with a non-zero code, never 0 in silence.
  process.on("uncaughtException", (error) => {
    logError("fatal error", error);
    close(1);
  });
  server.server.onerror = (error) => logError("message not read", error);
  server.server.onclose = () => {
    if (ending) return;
    process.stderr.write("kepler mcp: the connection closed unexpectedly.\n");
    close(1);
  };
  await server.connect(new LineTransport());
}
