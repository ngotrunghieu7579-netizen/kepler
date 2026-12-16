import { type Entry, isSkipped, readTranscriptFile, scanEntries } from "./read.js";

export interface CondenseOptions {
  /** Start here (a byte offset from an earlier `endByte`). A mid-line offset skips to the next line. */
  fromByte?: number;
  /** Cut the middle of the text when it is longer than this. No cap when absent. */
  maxChars?: number;
  /** A tool result keeps this many characters. */
  toolResultChars?: number;
}

export interface Condensed {
  text: string;
  /** Characters cut out by the cap (0 when nothing was cut). */
  omittedChars: number;
  /** Byte offset just past the last complete line read: the next call's `fromByte`. */
  endByte: number;
  /** Lines that were not JSON and were skipped. */
  brokenLines: number;
}

export interface Page {
  page: number;
  pages: number;
  text: string;
}

const TOOL_RESULT_CHARS = 300;
const ARG_CHARS = 120;
/** The head of an over-long text keeps this share of the cap; the tail keeps the rest. */
const HEAD_SHARE = 0.2;
/** The key to show for a tool call, first match wins. */
const ARG_KEYS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "query",
  "url",
  "description",
  "title",
  "prompt",
];

interface Item {
  /** User lines survive the cap; everything else may be cut. */
  user: boolean;
  text: string;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

function toolArgSummary(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const obj = input as Record<string, unknown>;
  for (const key of ARG_KEYS) {
    const v = obj[key];
    if (typeof v === "string" && v.trim() !== "") return clip(oneLine(v), ARG_CHARS);
  }
  for (const v of Object.values(obj)) {
    if (typeof v === "string" && v.trim() !== "") return clip(oneLine(v), ARG_CHARS);
  }
  if (Object.keys(obj).length === 0) return "";
  return clip(oneLine(JSON.stringify(obj)), ARG_CHARS);
}

/** The text of a tool result: a string, or the `text` blocks of an array (other blocks are skipped). */
/** The text of a tool_result `content`: a string, or the text blocks of an array. */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const b = block as { type?: unknown; text?: unknown };
    if (b && b.type === "text" && typeof b.text === "string") parts.push(b.text);
  }
  return parts.join("\n");
}

function itemsOf(e: Entry, resultChars: number): Item[] {
  if (isSkipped(e)) return [];
  if (e.type !== "user" && e.type !== "assistant") return [];
  const isUser = e.type === "user";
  const content = (e.message as { content?: unknown } | undefined)?.content;
  const blocks: unknown[] =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  const items: Item[] = [];
  for (const raw of blocks) {
    if (typeof raw !== "object" || raw === null) continue;
    const b = raw as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") {
      if (b.text.trim() === "") continue;
      if (isUser && e.isCompactSummary === true) {
        // The summary Claude Code writes after /compact: context, not something the person said.
        items.push({ user: false, text: `Earlier conversation, summarized: ${b.text.trim()}` });
      } else {
        items.push({ user: isUser, text: `${isUser ? "User" : "Claude"}: ${b.text.trim()}` });
      }
    } else if (b.type === "tool_use" && typeof b.name === "string") {
      items.push({ user: false, text: `→ ${b.name}(${toolArgSummary(b.input)})` });
    } else if (b.type === "tool_result") {
      const body = oneLine(toolResultText(b.content));
      const shown = body.length > resultChars ? `${body.slice(0, resultChars)}…` : body;
      items.push({ user: false, text: `${b.is_error === true ? "← error: " : "← "}${shown}` });
    }
    // thinking, image, tool_reference, and every unknown block type: skipped
  }
  return items;
}

const marker = (n: number): string => `[… ${n} characters omitted …]`;

/** Joins the items with newlines. */
const join = (texts: string[]): string => texts.join("\n");

/**
 * Cuts `items` to `maxChars`: the first 20% and the last 80% of the room for assistant and tool
 * lines stay, the middle becomes one marker, and every user line survives (in order, after the marker).
 * Returns null when the user lines alone do not fit.
 */
function cutItems(items: Item[], maxChars: number): { text: string; omitted: number } | null {
  const cost = (i: Item): number => i.text.length + 1;
  const userCost = items.filter((i) => i.user).reduce((n, i) => n + cost(i), 0);
  let room = maxChars - userCost;
  while (room > 0) {
    const headBudget = Math.floor(room * HEAD_SHARE);
    const tailBudget = room - headBudget;

    // The kept head and tail of the non-user items; each stops at the first line that does not fit.
    let headEnd = 0; // items[0..headEnd) are the head
    let used = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i] as Item;
      if (it.user) {
        headEnd = i + 1;
        continue;
      }
      if (used + cost(it) > headBudget) break;
      used += cost(it);
      headEnd = i + 1;
    }
    let tailStart = items.length; // items[tailStart..) are the tail
    used = 0;
    for (let i = items.length - 1; i >= headEnd; i--) {
      const it = items[i] as Item;
      if (it.user) {
        tailStart = i;
        continue;
      }
      if (used + cost(it) > tailBudget) break;
      used += cost(it);
      tailStart = i;
    }

    const middle = items.slice(headEnd, tailStart);
    const omitted = middle.filter((i) => !i.user).reduce((n, i) => n + i.text.length, 0);
    const texts = [
      ...items.slice(0, headEnd).map((i) => i.text),
      ...(omitted > 0 ? [marker(omitted)] : []),
      ...middle.filter((i) => i.user).map((i) => i.text),
      ...items.slice(tailStart).map((i) => i.text),
    ];
    const text = join(texts);
    if (text.length <= maxChars) return { text, omitted };
    room -= text.length - maxChars; // the markers cost room too: try again with less
  }
  return null;
}

/** Plain cut of one long text: 20% from the start, 80% from the end, a marker between. */
function cutPlain(text: string, maxChars: number): { text: string; omitted: number } {
  const keepFor = (omitted: number): number => maxChars - marker(omitted).length - 2;
  let keep = Math.max(0, keepFor(text.length - Math.max(0, maxChars)));
  keep = Math.max(0, keepFor(text.length - keep)); // the marker's digits changed: settle
  const head = Math.floor(keep * HEAD_SHARE);
  const tail = keep - head;
  const omitted = text.length - head - tail;
  const out = `${text.slice(0, head)}\n${marker(omitted)}\n${tail > 0 ? text.slice(text.length - tail) : ""}`;
  return { text: out, omitted };
}

/**
 * A short, readable form of a transcript for the summarizer: what people said and Claude answered
 * in full, each tool call as one line, tool output cut short, no thinking.
 */
export function condense(file: string, options: CondenseOptions = {}): Condensed {
  const buf = readTranscriptFile(file);
  const { entries, brokenLines, endByte } = scanEntries(buf, options.fromByte ?? 0);
  const resultChars = options.toolResultChars ?? TOOL_RESULT_CHARS;

  const items = entries.flatMap((e) => itemsOf(e, resultChars));
  const full = join(items.map((i) => i.text));
  const maxChars = options.maxChars;
  if (maxChars === undefined || full.length <= maxChars) {
    return { text: full, omittedChars: 0, endByte, brokenLines };
  }
  const cut = cutItems(items, maxChars) ?? cutPlain(full, maxChars);
  return { text: cut.text, omittedChars: cut.omitted, endByte, brokenLines };
}

/** One page of a long text, numbered from 1. An out-of-range page is moved into range. */
export function pageOf(text: string, page: number, pageChars = 20_000): Page {
  const pages = Math.max(1, Math.ceil(text.length / pageChars));
  const n = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  return { page: n, pages, text: text.slice((n - 1) * pageChars, n * pageChars) };
}
