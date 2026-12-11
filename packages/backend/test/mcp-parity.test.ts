import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_TOOLS } from "../src/mcp/server.js";
import { summarizerTools } from "../src/mcp/tools/summarizer.js";

// Exported ops that have no tool on purpose.
const NOT_TOOLS = new Set([
  "listMemories", // the app's list view
  "listMemoryRows", // the app's List sheet: every memory, no bodies
  "listSessionRows", // the app's Sessions timeline: every session
  "listSessions", // session_list wraps it with a total (mcp/tools/sessions.ts); the host calls it
  "countSessions", // session_list's total
  "countAll", // the app's dock counts
  "resolveProject", // shared helper
  "saveMemoryRow", // shared helper
  "applyMemoryUpdate", // shared helper
  "insertLink", // shared helper
  "listLinks", // shared helper (links shown by memory_get)
  "writeSessionSummary", // summarizer mode's session_write_summary, not in ALL_TOOLS
  "spaceScene", // app-only (ops-app-only/space.ts): the window's scene
  "memoryNeighbours", // app-only (ops-app-only/space.ts): what the scene lights around a memory
]);

const opsDir = fileURLToPath(new URL("../src/ops/", import.meta.url));

describe("MCP tools", () => {
  it("summarizer mode's writeSessionSummary is behind a tool", () => {
    const op = summarizerTools("s").find((t) => t.name === "session_write_summary");
    expect(op).toBeDefined();
    expect(ALL_TOOLS.map((t) => t.name)).not.toContain("session_write_summary");
  });

  it("cover every exported op", async () => {
    const used = new Set(ALL_TOOLS.map((t) => t.op));
    const unused: string[] = [];
    for (const file of readdirSync(opsDir).filter((f) => f.endsWith(".ts"))) {
      const mod = (await import(`../src/ops/${file}`)) as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        if (typeof value === "function" && !NOT_TOOLS.has(name) && !used.has(value as never)) {
          unused.push(`${file}:${name}`);
        }
      }
    }
    expect(unused).toEqual([]);
  });

  it("have unique names and descriptions of 60 to 600 characters", () => {
    expect(new Set(ALL_TOOLS.map((t) => t.name)).size).toBe(ALL_TOOLS.length);
    for (const t of [...ALL_TOOLS, ...summarizerTools("s")]) {
      expect(t.description.length, t.name).toBeGreaterThanOrEqual(60);
      expect(t.description.length, t.name).toBeLessThanOrEqual(600);
      // "ISO" is the one allowed acronym: session_list names its date format.
      expect(t.description.replace(/\bISO\b/g, ""), t.name).not.toMatch(/\b[A-Z]{3,}\b/);
    }
  });
});
