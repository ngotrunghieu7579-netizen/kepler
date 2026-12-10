// How the panel names people, kinds and dates. Sentence case, no all-caps, no "A · B" strings.
import type { Memory, MemoryVersion } from "@kepler/backend/protocol";

type Caller = MemoryVersion["changedBy"];

/** Who did something, at the start of a line: "Claude Code, Dec 2". */
export const WHO: Record<Caller, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  summarizer: "Summarizer",
  user: "You",
};

/** Who did something, inside a sentence: "Saved by you". */
export const BY: Record<Caller, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  summarizer: "the summarizer",
  user: "you",
};

export const KIND: Record<Memory["kind"], string> = {
  fact: "Fact",
  preference: "Preference",
  decision: "Decision",
  event: "Event",
  note: "Note",
  session_summary: "Session summary",
};

/** The kinds a person can choose; session summaries are written by the summarizer only. */
export const CHOOSABLE_KINDS = ["fact", "preference", "decision", "event", "note"] as const;

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const moment = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export const formatDay = (iso: string) => day.format(new Date(iso));
export const formatMoment = (iso: string) => moment.format(new Date(iso));

export const quoted = (title: string) => `“${title}”`;
