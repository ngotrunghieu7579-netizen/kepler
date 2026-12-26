import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { condense, pageOf } from "../src/transcripts/condense.js";
import { readTranscriptMeta } from "../src/transcripts/read.js";
import { freshDataDir } from "./helpers.js";

const FIXTURES = new URL("./fixtures/transcripts/", import.meta.url);
const fixture = (name: string): string => fileURLToPath(new URL(name, FIXTURES));

/** Writes lines (objects become JSON) to a temp file, each ending in a newline. */
function jsonl(lines: unknown[], opts: { trailing?: string } = {}): string {
  const file = join(freshDataDir(), "t.jsonl");
  const body = lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
  writeFileSync(file, `${body}\n${opts.trailing ?? ""}`);
  return file;
}

const user = (content: unknown, extra: object = {}) => ({
  type: "user",
  sessionId: "s1",
  cwd: "C:\\w",
  timestamp: "2026-01-01T00:00:00.000Z",
  message: { role: "user", content },
  ...extra,
});
const assistant = (content: unknown[], extra: object = {}) => ({
  type: "assistant",
  sessionId: "s1",
  cwd: "C:\\w",
  timestamp: "2026-01-01T00:00:05.000Z",
  message: { role: "assistant", content },
  ...extra,
});

describe("readTranscriptMeta", () => {
  it("reads the session id, cwd, times, byte size and entry count of a real-shaped file", () => {
    const file = fixture("short.jsonl");
    const meta = readTranscriptMeta(file);
    expect(meta.sessionId).toBe("11111111-1111-4111-8111-111111111111");
    expect(meta.cwd).toBe("C:\\Work\\demo-project");
    expect(meta.firstAt).toBe("2026-12-02T21:43:07.240Z");
    expect(meta.lastAt).toBe("2026-12-02T21:43:12.199Z");
    expect(meta.bytes).toBe(statSync(file).size);
    expect(meta.entries).toBe(31);
  });

  it("takes the latest ai-title", () => {
    expect(readTranscriptMeta(fixture("short.jsonl")).title).toBe("Demo project setup notes");
  });

  it("lets a custom-title (a rename) override the ai-title", () => {
    expect(readTranscriptMeta(fixture("tools-sidechain.jsonl")).title).toBe("Demo renamed session");
  });

  it("falls back to the first real user text, cut to 80 characters", () => {
    const long = "x".repeat(200);
    const file = jsonl([
      user("hello", { isMeta: true }),
      user([{ type: "tool_result", tool_use_id: "a", content: "r" }]),
      user(long),
      user("second"),
    ]);
    expect(readTranscriptMeta(file).title).toBe("x".repeat(80));
  });

  it("has no title when there is nothing to take one from", () => {
    expect(readTranscriptMeta(jsonl([{ type: "attachment" }])).title).toBeUndefined();
  });

  it("ignores sidechain entries for the title, the times and the session", () => {
    const file = jsonl([
      user("Sub question", { isSidechain: true, timestamp: "2020-01-01T00:00:00.000Z" }),
      user("Main question"),
    ]);
    const meta = readTranscriptMeta(file);
    expect(meta.title).toBe("Main question");
    expect(meta.firstAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("skips broken lines, including a last line cut off", () => {
    const meta = readTranscriptMeta(fixture("broken-line.jsonl"));
    expect(meta.sessionId).toBe("33333333-3333-4333-8333-333333333333");
    expect(meta.entries).toBeGreaterThan(20);
  });

  it("throws a clear error for a missing file and for an empty one", () => {
    const dir = freshDataDir();
    expect(() => readTranscriptMeta(join(dir, "nope.jsonl"))).toThrow(/not found/i);
    const empty = join(dir, "empty.jsonl");
    writeFileSync(empty, "");
    expect(() => readTranscriptMeta(empty)).toThrow(/empty/i);
  });
});

describe("condense", () => {
  it("keeps user text (string and block forms) and assistant text in full", () => {
    const file = jsonl([
      user("First question"),
      assistant([{ type: "text", text: "An answer.\nOn two lines." }]),
      user([{ type: "text", text: "Second question" }]),
    ]);
    const { text } = condense(file);
    expect(text).toContain("First question");
    expect(text).toContain("An answer.\nOn two lines.");
    expect(text).toContain("Second question");
    expect(text.indexOf("First question")).toBeLessThan(text.indexOf("An answer."));
    expect(text.indexOf("An answer.")).toBeLessThan(text.indexOf("Second question"));
  });

  it("renders a tool_use as one arrow line with a short argument summary", () => {
    const file = jsonl([
      assistant([
        { type: "tool_use", id: "1", name: "Bash", input: { command: "ls -la\necho  hi" } },
        { type: "tool_use", id: "2", name: "Read", input: { file_path: "C:\\a\\b.ts", limit: 5 } },
        { type: "tool_use", id: "3", name: "Mystery", input: { zeta: 1, alpha: "first string" } },
        { type: "tool_use", id: "4", name: "NoArgs", input: {} },
      ]),
    ]);
    const lines = condense(file).text.split("\n");
    expect(lines).toContain("→ Bash(ls -la echo hi)");
    expect(lines).toContain("→ Read(C:\\a\\b.ts)");
    expect(lines).toContain("→ Mystery(first string)");
    expect(lines).toContain("→ NoArgs()");
  });

  it("clips a very long argument summary to one line", () => {
    const file = jsonl([
      assistant([{ type: "tool_use", id: "1", name: "Bash", input: { command: "y".repeat(500) } }]),
    ]);
    const line = condense(file).text.split("\n")[0] as string;
    expect(line.startsWith("→ Bash(yyy")).toBe(true);
    expect(line.length).toBeLessThan(200);
  });

  it("renders a tool_result as an arrow line with its first 300 characters", () => {
    const file = jsonl([
      user([{ type: "tool_result", tool_use_id: "1", content: `${"a".repeat(299)}BCDEFG` }]),
      user([
        {
          type: "tool_result",
          tool_use_id: "2",
          content: [
            { type: "text", text: "from a block" },
            { type: "tool_reference", tool_name: "x" },
          ],
        },
      ]),
    ]);
    const lines = condense(file).text.split("\n");
    const first = lines[0] as string;
    expect(first.startsWith(`← ${"a".repeat(299)}B`)).toBe(true);
    expect(first).not.toContain("BC");
    expect(lines[1]).toBe("← from a block");
  });

  it("honours toolResultChars", () => {
    const file = jsonl([user([{ type: "tool_result", tool_use_id: "1", content: "abcdefghij" }])]);
    expect(condense(file, { toolResultChars: 4 }).text).toContain("← abcd");
    expect(condense(file, { toolResultChars: 4 }).text).not.toContain("abcde");
  });

  it("skips thinking, images, sidechain and isMeta entries, and unknown types and blocks", () => {
    const file = jsonl([
      user("Real question"),
      assistant([{ type: "thinking", thinking: "SECRET-THOUGHT" }]),
      assistant([{ type: "image", source: "SECRET-IMAGE" }]),
      assistant([{ type: "advisor_tool_result", content: "SECRET-ADVISOR" }]),
      user("SECRET-META", { isMeta: true }),
      user("SECRET-SIDE", { isSidechain: true }),
      assistant([{ type: "text", text: "SECRET-SIDE-A" }], { isSidechain: true }),
      { type: "attachment", attachment: "SECRET-ATTACH" },
      { type: "some-new-type", message: { content: "SECRET-NEW" } },
      assistant([{ type: "text", text: "Real answer" }]),
    ]);
    const { text } = condense(file);
    expect(text).not.toContain("SECRET");
    expect(text).toContain("Real question");
    expect(text).toContain("Real answer");
  });

  it("renders the real-shaped fixtures: tools, results and no sidechain text", () => {
    const { text } = condense(fixture("tools-sidechain.jsonl"));
    expect(text).toContain("User message 1 about the demo project.");
    expect(text).toContain("User message 3 about the demo project.");
    expect(text).toContain("Assistant message 2 about the demo project.");
    expect(text).toContain("→ Glob(demo-value)");
    expect(text).toContain("← demo result output");
    expect(text).not.toContain("Subagent message");
    expect(text).not.toContain("User message 4");
    expect(text).not.toContain("Reasoning about");
  });

  it("does not throw on a broken line, and counts it", () => {
    const result = condense(fixture("broken-line.jsonl"));
    expect(result.text).toContain("User message 1 about the demo project.");
    expect(result.text).toContain("Assistant message 2 about the demo project.");
    // A half line and a line that is not JSON; the blank line and the unfinished last line are not broken lines.
    expect(result.brokenLines).toBe(2);
  });

  it("marks an error result and files a /compact summary as context, not as the user's words", () => {
    const file = jsonl([
      user([{ type: "tool_result", tool_use_id: "1", content: "boom", is_error: true }]),
      user("Summary of before", { isCompactSummary: true }),
    ]);
    const lines = condense(file).text.split("\n");
    expect(lines[0]).toBe("← error: boom");
    expect(lines[1]).toBe("Earlier conversation, summarized: Summary of before");
  });

  it("returns the offset just past the last complete line", () => {
    const file = fixture("short.jsonl");
    expect(condense(file).endByte).toBe(statSync(file).size);
  });

  it("does not consume a last line that has no newline yet", () => {
    const first = JSON.stringify(user("Q one"));
    const partial = JSON.stringify(user("Q two")).slice(0, 20);
    const file = jsonl([first], { trailing: partial });
    const result = condense(file);
    expect(result.text).toContain("Q one");
    expect(result.endByte).toBe(Buffer.byteLength(`${first}\n`));
  });

  it("with fromByte returns only the new part", () => {
    const dir = freshDataDir();
    const file = join(dir, "g.jsonl");
    const one = `${JSON.stringify(user("Old question"))}\n`;
    writeFileSync(file, one);
    const first = condense(file);
    expect(first.text).toContain("Old question");
    writeFileSync(file, `${one}${JSON.stringify(user("New question"))}\n`);
    const second = condense(file, { fromByte: first.endByte });
    expect(second.text).toContain("New question");
    expect(second.text).not.toContain("Old question");
    expect(second.endByte).toBe(statSync(file).size);
  });

  it("starts at a line boundary when fromByte lands mid-line", () => {
    const one = `${JSON.stringify(user("Old question"))}\n`;
    const file = jsonl([user("Old question"), user("New question")]);
    const result = condense(file, { fromByte: Math.floor(one.length / 2) });
    expect(result.text).not.toContain("Old question");
    expect(result.text).toContain("New question");
    expect(result.brokenLines).toBe(0);
  });

  it("gives empty text when fromByte is at or past the end", () => {
    const file = jsonl([user("Q")]);
    const size = statSync(file).size;
    expect(condense(file, { fromByte: size }).text).toBe("");
    expect(condense(file, { fromByte: size }).endByte).toBe(size);
    expect(condense(file, { fromByte: size + 100 }).text).toBe("");
  });

  it("throws a clear error for a missing file and for an empty one", () => {
    const dir = freshDataDir();
    expect(() => condense(join(dir, "nope.jsonl"))).toThrow(/not found/i);
    const empty = join(dir, "empty.jsonl");
    writeFileSync(empty, "");
    expect(() => condense(empty)).toThrow(/empty/i);
  });

  describe("over the cap", () => {
    function longConversation(): string {
      const lines: unknown[] = [];
      for (let i = 0; i < 40; i++) {
        lines.push(user(`USERLINE-${i}`));
        lines.push(assistant([{ type: "text", text: `ASSISTANT-${i} ${"z".repeat(200)}` }]));
      }
      return jsonl(lines);
    }

    it("returns everything when it fits", () => {
      const result = condense(longConversation(), { maxChars: 1_000_000 });
      expect(result.omittedChars).toBe(0);
      expect(result.text).not.toContain("omitted");
    });

    it("cuts the middle, marks it, and keeps every user line", () => {
      const result = condense(longConversation(), { maxChars: 3000 });
      expect(result.omittedChars).toBeGreaterThan(0);
      expect(result.text.length).toBeLessThanOrEqual(3000);
      expect(result.text).toMatch(/\[… \d+ characters omitted …\]/);
      for (let i = 0; i < 40; i++) expect(result.text).toContain(`USERLINE-${i}`);
      expect(result.text).toContain("ASSISTANT-0 ");
      expect(result.text).toContain("ASSISTANT-39 ");
      expect(result.text).not.toContain("ASSISTANT-20 ");
    });

    it("keeps more of the end than of the start", () => {
      const result = condense(longConversation(), { maxChars: 6000 });
      const kept = [...result.text.matchAll(/ASSISTANT-(\d+) /g)].map((m) => Number(m[1]));
      expect(kept.length).toBeGreaterThan(2);
      const head = kept.filter((n) => n < 20).length;
      const tail = kept.filter((n) => n >= 20).length;
      expect(tail).toBeGreaterThan(head);
    });

    it("is deterministic", () => {
      const file = longConversation();
      expect(condense(file, { maxChars: 3000 })).toEqual(condense(file, { maxChars: 3000 }));
    });

    it("falls back to a plain head and tail cut when user text alone is over the cap", () => {
      const file = jsonl([user("HEAD".padEnd(500, "h")), user("TAIL".padEnd(500, "t"))]);
      const result = condense(file, { maxChars: 300 });
      expect(result.text.length).toBeLessThanOrEqual(300);
      expect(result.text).toMatch(/\[… \d+ characters omitted …\]/);
      expect(result.text.startsWith("User: HEAD")).toBe(true);
      expect(result.text.endsWith("ttt")).toBe(true);
      expect(result.omittedChars).toBeGreaterThan(0);
    });
  });
});

describe("pageOf", () => {
  const text = "a".repeat(45_000);

  it("splits into pages of pageChars with the count", () => {
    expect(pageOf(text, 1)).toEqual({ page: 1, pages: 3, text: "a".repeat(20_000) });
    expect(pageOf(text, 3).text.length).toBe(5_000);
    expect(pageOf(text, 2, 10_000).pages).toBe(5);
  });

  it("clamps the page number", () => {
    expect(pageOf(text, 99).page).toBe(3);
    expect(pageOf(text, 0).page).toBe(1);
    expect(pageOf(text, -4).page).toBe(1);
  });

  it("gives one empty page for empty text", () => {
    expect(pageOf("", 1)).toEqual({ page: 1, pages: 1, text: "" });
  });
});

describe("Codex attachment titles", () => {
  const wrapper =
    "# Files mentioned by the user:\n\n## codex-clipboard-00000000-0000-4000-8000-000000000001.png: /tmp/image.png\nImage attachment: true\n## notes.txt: /tmp/notes.txt\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\n";
  const rollout = (...messages: string[]) =>
    jsonl([
      { type: "session_meta", payload: { id: "thread" } },
      ...messages.map((content) => ({
        type: "response_item",
        payload: { type: "message", role: "user", content },
      })),
    ]);
  it("extracts the request before truncation and preserves genuine filenames", () => {
    expect(readTranscriptMeta(rollout(`${wrapper}Fix notes.txt`)).title).toBe("Fix notes.txt");
    expect(readTranscriptMeta(rollout("# Review codex-clipboard-example.png")).title).toBe(
      "# Review codex-clipboard-example.png",
    );
  });
  it("shortens a long request at a word boundary", () => {
    const lead = "Fix scrolling in the project sidebar when navigating long lists with the";
    expect(readTranscriptMeta(rollout(`${wrapper}${lead} keyboard`)).title).toBe(`${lead}…`);
  });
  it("skips empty requests", () => {
    expect(readTranscriptMeta(rollout(wrapper)).title).toBeUndefined();
    expect(readTranscriptMeta(rollout(wrapper, "Next request")).title).toBe("Next request");
  });
});

it("keeps the task when Codex puts a skill link first and image tags last", () => {
  const skill =
    "[$plan:plan](/Users/example/.codex/plugins/cache/openai-bundled/plan/0.45.2/skills/plan/SKILL.md)";
  const image = '<image name=[Image #1] path="/tmp/codex-clipboard-abc.png">\n</image>';
  const request = (task: string) =>
    jsonl([
      { type: "session_meta", payload: { id: "thread" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: `# Files mentioned by the user:\n## codex-clipboard-abc.png: /tmp/screenshot.png\n## My request:\n${skill}\n${task}\n${image}`,
        },
      },
    ]);
  expect(readTranscriptMeta(request("Finish UI changes")).title).toBe("Finish UI changes");
  expect(readTranscriptMeta(request("")).title).toBeUndefined();
});
