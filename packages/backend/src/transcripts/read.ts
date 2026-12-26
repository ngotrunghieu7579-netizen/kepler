import { readFileSync } from "node:fs";
import { attachmentTitle, requestText, usableTitle } from "../session-title.js";
import { type CodexSessionMeta, codexEntryToClaude, codexMetaOf, isCodexRollout } from "./codex.js";

/**
 * A defensive reader for Claude Code's session transcripts (`<sessionId>.jsonl`).
 * Fast path: plain `fs` only, no `ops/`, `mcp/`, zod or embeddings.
 *
 * What it relies on (blueprint §5.1): one JSON object per line; a last line that may be cut off
 * while Claude is writing; unknown entry and block types. It never relies on `parentUuid` chains.
 */

export type Entry = Record<string, unknown>;

export interface TranscriptMeta {
  sessionId?: string;
  cwd?: string;
  /** Earliest and latest `timestamp` (ISO strings) of the main conversation. */
  firstAt?: string;
  lastAt?: string;
  title?: string;
  /** Original truncated attachment header, only for matching pre-upgrade rows. */
  legacyAttachmentTitle?: string;
  /** Size of the file in bytes. */
  bytes: number;
  /** Lines that parsed as JSON objects. */
  entries: number;
}

export interface Scan {
  codex?: CodexSessionMeta;
  entries: Entry[];
  /** Non-blank lines that were not a JSON object. */
  brokenLines: number;
  /** The byte offset just past the last complete (newline-terminated) line read. */
  endByte: number;
}

const NEWLINE = 0x0a;
const TITLE_CHARS = 80;

function shortenRequest(text: string): string {
  if (text.length <= TITLE_CHARS) return text;
  const boundary = text.lastIndexOf(" ", TITLE_CHARS);
  // Keep unbroken text (including languages without spaces) readable and UTF-16 intact.
  if (boundary < TITLE_CHARS / 2) return text.slice(0, TITLE_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  return boundary === TITLE_CHARS ? text.slice(0, boundary) : `${text.slice(0, boundary)}…`;
}

/** The whole file, or a clear error when it is missing or empty. */
export function readTranscriptFile(file: string): Buffer {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Transcript not found: ${file}`);
    }
    throw new Error(`Could not read the transcript ${file}: ${(err as Error).message}`);
  }
  if (buf.length === 0) throw new Error(`Transcript is empty: ${file}`);
  return buf;
}

/**
 * Parses the complete lines from `fromByte`. A `fromByte` inside a line skips to the next line.
 * A last line with no newline yet is left alone, so a growing file is re-read from `endByte`.
 */
export function scanLines(buf: Buffer, fromByte = 0): Scan {
  const entries: Entry[] = [];
  let brokenLines = 0;
  let pos = Math.max(0, Math.min(Math.floor(fromByte), buf.length));
  if (pos > 0 && buf[pos - 1] !== NEWLINE) {
    const nl = buf.indexOf(NEWLINE, pos);
    if (nl === -1) return { entries, brokenLines, endByte: pos };
    pos = nl + 1;
  }
  let endByte = pos;
  while (pos < buf.length) {
    const nl = buf.indexOf(NEWLINE, pos);
    if (nl === -1) break;
    const line = buf.toString("utf8", pos, nl).trim();
    pos = nl + 1;
    endByte = pos;
    if (line === "") continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        entries.push(value as Entry);
      } else brokenLines++;
    } catch {
      brokenLines++;
    }
  }
  return { entries, brokenLines, endByte };
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * The entries of `buf` from `fromByte`, as Claude Code transcript entries. A Codex rollout (its
 * first line is `session_meta`) is mapped line by line (transcripts/codex.ts); a Claude Code
 * transcript is returned as it is.
 */
export function scanEntries(buf: Buffer, fromByte = 0): Scan {
  const scan = scanLines(buf, fromByte);
  if (!isCodexRollout(buf)) return scan;
  // The session's folder is on the first line; from the start, every entry carries it.
  const codex = fromByte === 0 && scan.entries[0] ? codexMetaOf(scan.entries[0]) : undefined;
  const cwd = codex?.cwd;
  if (codex) scan.codex = codex;
  const entries: Entry[] = [];
  for (const e of scan.entries) {
    const mapped = codexEntryToClaude(e, cwd);
    if (mapped) entries.push(mapped);
  }
  return { ...scan, entries };
}

/** True for entries the reader ignores wherever they appear: injected text and subagent entries. */
export function isSkipped(e: Entry): boolean {
  return e.isMeta === true || e.isSidechain === true;
}

/** The text of a user entry that a person typed: a plain string, or the `text` blocks of an array. */
export function userTypedText(e: Entry): string {
  const message = e.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const b = block as { type?: unknown; text?: unknown };
    if (b && b.type === "text" && typeof b.text === "string") parts.push(b.text);
  }
  return parts.join("\n");
}

export function readTranscriptMeta(file: string): TranscriptMeta {
  const buf = readTranscriptFile(file);
  const raw = scanLines(buf).entries;
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let entries = raw;
  if (isCodexRollout(buf)) {
    const codex = raw.length > 0 ? codexMetaOf(raw[0] as Entry) : undefined;
    sessionId = codex?.id;
    cwd = codex?.cwd;
    entries = raw.flatMap((e): Entry[] => {
      const mapped = codexEntryToClaude(e, cwd);
      return mapped ? [mapped] : [];
    });
  }
  let firstAt: string | undefined;
  let lastAt: string | undefined;
  let aiTitle: string | undefined;
  let customTitle: string | undefined;
  let legacyFirstText: string | undefined;
  let firstUserText: string | undefined;

  for (const e of entries) {
    if (e.type === "ai-title") aiTitle = str(e.aiTitle)?.trim() || aiTitle;
    else if (e.type === "custom-title") customTitle = str(e.customTitle)?.trim() || customTitle;
    if (isSkipped(e)) continue;
    sessionId ??= str(e.sessionId);
    if (e.type !== "user" && e.type !== "assistant") continue;
    cwd ??= str(e.cwd);
    const at = str(e.timestamp);
    if (at !== undefined) {
      if (firstAt === undefined || at < firstAt) firstAt = at;
      if (lastAt === undefined || at > lastAt) lastAt = at;
    }
    if (firstUserText === undefined && e.type === "user") {
      const rawText = userTypedText(e);
      if (!legacyFirstText && rawText.trim())
        legacyFirstText = rawText.replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS);
      const text = requestText(rawText).replace(/\s+/g, " ").trim();
      if (usableTitle(text)) firstUserText = shortenRequest(text);
    }
  }

  // `entries` counts the file's readable lines, whatever their format.
  const meta: TranscriptMeta = { bytes: buf.length, entries: raw.length };
  if (sessionId !== undefined) meta.sessionId = sessionId;
  if (cwd !== undefined) meta.cwd = cwd;
  if (firstAt !== undefined) meta.firstAt = firstAt;
  if (lastAt !== undefined) meta.lastAt = lastAt;
  const title = customTitle ?? (aiTitle && usableTitle(aiTitle) ? aiTitle : firstUserText);
  if (legacyFirstText && attachmentTitle(legacyFirstText))
    meta.legacyAttachmentTitle = legacyFirstText;
  if (title !== undefined) meta.title = title;
  return meta;
}
