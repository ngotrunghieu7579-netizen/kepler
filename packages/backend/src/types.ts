// Shared types. Type-only: the renderer imports these without pulling in any back-end code.
import type { ReferenceState, RefState } from "./references/states.js";

/**
 * The coding agents Kepler connects through a JSON config file of their own (connect/agents.ts),
 * added 2026-12-12. Memory tools only: their sessions are not captured.
 */
export type ConfigAgent = "cursor" | "copilot" | "gemini-cli" | "antigravity" | "zed";
export const CONFIG_AGENTS: readonly ConfigAgent[] = [
  "cursor",
  "copilot",
  "gemini-cli",
  "antigravity",
  "zed",
];

/** Every client Kepler can connect, in the order Settings lists them. */
export type ConnectClient = "claude-code" | "claude-desktop" | "codex" | ConfigAgent;
export const CONNECT_CLIENTS: readonly ConnectClient[] = [
  "claude-code",
  "claude-desktop",
  "codex",
  ...CONFIG_AGENTS,
];

/** Who made a change. Goes into history. */
export type Caller = ConnectClient | "summarizer" | "user";
export const CALLERS: readonly Caller[] = [...CONNECT_CLIENTS, "summarizer", "user"];

export type MemoryKind = "fact" | "preference" | "decision" | "event" | "note" | "session_summary";
export const MEMORY_KINDS = [
  "fact",
  "preference",
  "decision",
  "event",
  "note",
  "session_summary",
] as const satisfies readonly MemoryKind[];

export interface Memory {
  id: string;
  title: string;
  body: string;
  kind: MemoryKind;
  scope: "general" | "project";
  projectId: string | null;
  source: Caller;
  sessionId: string | null;
  pinned: boolean;
  archived: boolean;
  /** Set only on a failed approach (issue #60): why it was ruled out. */
  failedWhy?: string;
  createdAt: string;
  updatedAt: string;
}

/** What a reader needs beside a memory marked as a failed approach. */
export interface FailedApproach {
  why: string;
  /** The memory is archived: the failure no longer applies, or it was wrong or merged. */
  archived?: true;
  /** With archived: the reason given then, when there was one. */
  archivedReason?: string;
  /** The live decisions with a `supports` link to it: what was decided because of it. */
  decisions: { id: string; title: string }[];
}

/** A project's color is the name of a ramp; the app turns it into planet and chrome colors. */
export type ProjectRamp =
  | "slate-blue"
  | "sage"
  | "mauve"
  | "steel-teal"
  | "dusty-rose"
  | "iris"
  | "deep-ocean"
  | "plum"
  | "moss"
  | "glacier";
export const PROJECT_RAMPS = [
  "slate-blue",
  "sage",
  "mauve",
  "steel-teal",
  "dusty-rose",
  "iris",
  "deep-ocean",
  "plum",
  "moss",
  "glacier",
] as const satisfies readonly ProjectRamp[];

/** Planet surface names the app offers. Empty until milestone 4 adds the texture set. */
export const PROJECT_SURFACES: readonly string[] = [];

export interface Project {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: ProjectRamp;
  /** A planet surface chosen by hand, or null to let the app pick one. */
  surface: string | null;
  /** Ids of other projects whose pinned memories join this project's briefing. */
  briefWith: string[];
  archived: boolean;
  createdBy: Caller;
  createdAt: string;
  updatedAt: string;
}

/** Who changed a document: a caller, or the user editing the file outside Kepler. */
export type DocAuthor = Caller | "outside-editor";

/** One document in a project's folder, as listed in an overview. */
export interface DocEntry {
  path: string;
  title: string;
  updatedAt: string;
  recycled: boolean;
}

/** What a link or a link_event row can point to. */
export type LinkTargetType = "memory" | "session" | "document" | "handoff" | "skill" | "attachment";

export type LinkKind =
  | "related"
  | "supersedes"
  | "derived_from"
  | "conflicts_with"
  | "depends_on"
  | "supports";

/** "archived": that failed approach no longer applies, or was wrong or merged. */
export type FailedMark = true | "archived";

/** One link as seen from a memory: out = this memory links to it, in = it links to this memory. */
export type LinkView = {
  direction: "out" | "in";
  kind: LinkKind;
  id: string;
  type: LinkTargetType;
  title: string;
  /** The memory at the other end is a failed approach, so the link is no endorsement of it. */
  failed?: FailedMark;
};

export type ChangeTag = "revision" | "evolution";
export type Attribution = "automatic" | "explicit";

export interface MemoryVersion {
  version: number;
  title: string;
  body: string;
  kind: MemoryKind;
  projectId: string | null;
  pinned: boolean;
  archived: boolean;
  /** Set only while it was marked as a failed approach. */
  failedWhy?: string;
  changedBy: Caller;
  reason: string | null;
  change: ChangeTag;
  sessionId: string | null;
  attribution: Attribution | null;
  createdAt: string;
}

export interface MemoryDetail {
  reviewHistory?: ReturnType<typeof import("./db/reviews.js").reviewHistory>;
  memory: Memory;
  project: { id: string; name: string } | null;
  session: { id: string; title: string } | null;
  links: LinkView[];
  /** Only for a memory marked as a failed approach. */
  failedApproach?: FailedApproach;
}

/**
 * `codex` is OpenAI's Codex (CLI and desktop app), added 2026-12-08. The config agents (2026-12-12)
 * have sessions only through session_save_summary.
 */
export type SessionClient = ConnectClient;

export interface Session {
  id: string;
  client: SessionClient;
  projectId: string | null;
  cwd: string | null;
  title: string;
  startedAt: string;
  endedAt: string | null;
  summaryMemoryId: string | null;
  archived: boolean;
  /** True when a summary memory exists. */
  summarized: boolean;
}

export interface SessionDetail {
  session: Session;
  summary: Memory | null;
  /** Memories saved during the session, the summary excluded. */
  memories: Memory[];
  transcript: SessionTranscript;
  /** Only with include_briefings: the exact briefings the session received. */
  briefings?: import("./db/briefing-record.js").RecordedBriefing[];
}

/** One page of a session's condensed transcript, or why there is none. */
export type SessionTranscript =
  | { available: true; page: number; pages: number; text: string; note?: string }
  | { available: false; note: string };

/** One keyword-search result. A session summary comes back as a session; a document hit is its best chunk. */
export type SearchHit = {
  type: "memory" | "session" | "document";
  id: string;
  title: string;
  snippet: string;
  kind?: MemoryKind;
  path?: string;
  project: { id: string; name: string } | null;
  pinned: boolean;
  updatedAt: string;
  score: number;
  /**
   * Memories and sessions only: the newest live memory that replaces this one (a `supersedes`
   * link). Set only when a replaced memory is shown, that is pinned or include_superseded.
   */
  replacedBy?: { id: string; title: string };
  /**
   * Memories and sessions only: the live memories that disagree with this one (a `conflicts_with`
   * link), each with its title and first line. Set only while the conflict is unresolved, whether
   * or not the other memory matched the query.
   */
  conflictsWith?: { id: string; title: string; snippet: string }[];
  /** Memories only: it is an approach that was tried and ruled out, not advice. */
  failedApproach?: FailedApproach;
  /** Memories only: a memory or file it depends on has changed since this one was written or checked. */
  dependencyChanged?: true;
  /** Memory hits only: the memory's home topic, or null while it is loose (issue #29). */
  topic?: { id: string; name: string } | null;
  /** Memory hits only: the other topics it is listed in too. Left out when there are none. */
  alsoIn?: { id: string; name: string }[];
};

export interface TraceEvolution {
  version: number;
  createdAt: string;
  reason: string;
  changedBy: Caller;
  sessionId: string | null;
  /** Revisions since the previous evolution, or since version 1. */
  revisionsBefore: number;
  /** The references that arrived with this version (their ids). */
  referencesAdded: string[];
}

export interface TraceReference extends ReferenceState {
  id: string;
  kind: LinkKind;
  addedInVersion: number | null;
  addedAt: string;
  addedBy: string;
  /** The memory it refers to is a failed approach. */
  failed?: FailedMark;
  /**
   * On a depends_on reference in the current trace (not at_version): the memory it depends on
   * evolved since this was recorded and since this memory's newest version, the rule the
   * briefing, search, memory_get's note and the space use. Absent otherwise.
   */
  dependencyChanged?: true;
  /** With dependencyChanged: the version of that memory's newest such evolution. */
  evolvedInVersion?: number;
}

export interface TraceSession {
  id: string;
  title: string | null;
  client: string | null;
  versions: number[];
  attribution: Attribution;
  skills: {
    name: string;
    skillId: string | null;
    version: number | null;
    invokedAt: string | null;
  }[];
  /** The briefings the session received: this memory's version in each, null when it was not in it. */
  briefings: { at: string; source: "hook" | "memory_briefing"; version: number | null }[];
  /** The commits and PRs the session made: shown through the session, never as references. */
  commits: {
    kind: "commit" | "pr";
    ref: string;
    repo: string | null;
    title: string | null;
    url: string | null;
    now: { state: RefState; text: string };
  }[];
}

export interface TraceFile {
  path: string;
  title: string;
  state: RefState;
  text: string;
  /** It changed or went missing since this memory was last checked. */
  changed?: true;
}

export interface MemoryTrace {
  id: string;
  /** The title and version at atVersion, else the current ones. */
  title: string;
  version: number;
  atVersion: number | null;
  evolutions?: TraceEvolution[];
  references?: TraceReference[];
  /** Files it relies on, with their state now. Left out when there are none. */
  files?: TraceFile[];
  sessions?: TraceSession[];
}
