// How the panel names people, kinds and dates. Sentence case, no all-caps, no "A · B" strings.
import type { LinkView, Memory, MemoryVersion } from "@kepler/backend/protocol";
import { AGENT_INFO, CLAUDE_AGENT, CONFIG_AGENTS, type ConfigAgent } from "../data/agents";

type Caller = MemoryVersion["changedBy"];

/** Who did something, at the start of a line: "Claude Code, Dec 2". */
/** The other coding agents' names, the same at the start of a line and inside one. */
const AGENT_NAMES = Object.fromEntries(
  CONFIG_AGENTS.map((agent) => [agent, AGENT_INFO[agent].name]),
) as Record<ConfigAgent, string>;

export const WHO: Record<Caller, string> = {
  "claude-code": CLAUDE_AGENT,
  "claude-desktop": CLAUDE_AGENT,
  codex: "Codex",
  ...AGENT_NAMES,
  summarizer: "Summarizer",
  user: "You",
};

/** Who did something, inside a sentence: "Saved by you". */
export const BY: Record<Caller, string> = {
  "claude-code": CLAUDE_AGENT,
  "claude-desktop": CLAUDE_AGENT,
  codex: "Codex",
  ...AGENT_NAMES,
  summarizer: "the summarizer",
  user: "you",
};

/** The tag on a memory marked as an approach that was tried and ruled out (issue #60). */
export const FAILED = "Failed approach";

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

const dayAndYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
/** A day, with its year when that is not this one. */
export function formatDay(iso: string) {
  const at = new Date(iso);
  return (at.getFullYear() === new Date().getFullYear() ? day : dayAndYear).format(at);
}
export const formatMoment = (iso: string) => moment.format(new Date(iso));

export const quoted = (title: string) => `“${title}”`;

/** A link named from this memory's side. */
export function linkLabel(link: LinkView): string {
  const name = relationName(link);
  if (!link.failed) return name;
  return `${name} · failed approach${link.failed === "archived" ? " (archived)" : ""}`;
}

function relationName(link: LinkView): string {
  switch (link.kind) {
    case "related":
      return "Related";
    case "supersedes":
      return link.direction === "out" ? "Replaces" : "Replaced by";
    case "derived_from":
      return link.direction === "out" ? "Derived from" : "Source of";
    case "conflicts_with":
      return "Conflicts with";
    case "depends_on":
      return link.direction === "out" ? "Depends on" : "Needed by";
    case "supports":
      // A supports link points from a memory to its evidence.
      return link.direction === "out" ? "Supported by" : "Supports";
  }
}
