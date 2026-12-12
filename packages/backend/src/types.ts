// Shared types. Type-only: the renderer imports these without pulling in any back-end code.

/** Who made a change. Goes into history. */
export type Caller = "claude-code" | "claude-desktop" | "codex" | "summarizer" | "user";
export const CALLERS: readonly Caller[] = [
  "claude-code",
  "claude-desktop",
  "codex",
  "summarizer",
  "user",
];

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
  createdAt: string;
  updatedAt: string;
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

export type LinkKind = "related" | "supersedes" | "derived_from" | "conflicts_with";

/** One link as seen from a memory: out = this memory links to it, in = it links to this memory. */
export type LinkView = {
  direction: "out" | "in";
  kind: LinkKind;
  id: string;
  type: "memory" | "session" | "document";
  title: string;
};

export interface MemoryVersion {
  version: number;
  title: string;
  body: string;
  kind: MemoryKind;
  projectId: string | null;
  pinned: boolean;
  archived: boolean;
  changedBy: Caller;
  reason: string | null;
  createdAt: string;
}

export interface MemoryDetail {
  memory: Memory;
  project: { id: string; name: string } | null;
  session: { id: string; title: string } | null;
  links: LinkView[];
}

/** `codex` is OpenAI's Codex (CLI and desktop app), added 2026-12-08. */
export type SessionClient = "claude-code" | "claude-desktop" | "codex";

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
};
