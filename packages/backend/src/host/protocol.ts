import type { HandoffRequest, HandoffResults } from "../ops-app-only/handoffs.js";
import type { ShareMode, ShareStatus } from "../skills/share.js";

export type {
  Detail as HandoffDetail,
  Summary as HandoffSummary,
  Work as HandoffWork,
} from "../handoffs/schema.js";
export type { HandoffInputs, HandoffRequest, HandoffResults } from "../ops-app-only/handoffs.js";

// The messages between the renderer and the app's back-end host, over a MessagePort.
// Type-only: the renderer imports this file for types and never loads back-end code.

import type { BackupConfig, TopicsConfig } from "../config.js";
import type {
  AiKeyInput,
  AiSettings,
  AiTest,
  SetAiInput,
  SetAiKeyInput,
} from "../ops-app-only/ai.js";
import type { SortBatch } from "../sorting/batches.js";
import type { SummaryCoverage } from "../summarize/coverage.js";

export type { NotReady, Provider } from "../ai/types.js";
export type { AiSettings, AiTest } from "../ops-app-only/ai.js";
export type { SortBatch } from "../sorting/batches.js";
export type { SummaryCoverage } from "../summarize/coverage.js";

import type { ConnectStep } from "../connect/apply.js";
import type { RestartResult } from "../connect/desktop-process.js";
import type {
  ConnectErrorCode,
  ConnectAction as ConnectFailureAction,
  ConnectFailureInfo,
} from "../connect/errors.js";
import type { ConnectionState } from "../connect/status.js";
import type { ModelHealth } from "../embed/model.js";
import type {
  SessionDetailView,
  SessionRowView,
  SessionView,
  SummaryState,
} from "../jobs/summary-state.js";
import type { maintenanceReport } from "../maintenance/library.js";
import type { Counts } from "../ops/counts.js";
import type {
  DocCurrent,
  DocRefInput,
  DocVersionEntry,
  MoveDocInput,
  ReadDocInput,
  RestoreDocVersionInput,
  WriteDocInput,
  WriteDocResult,
} from "../ops/docs.js";
import type {
  IgnoredPath,
  IgnorePathInput,
  LinkPathInput,
  LinkPathResult,
} from "../ops/folders.js";
import type { knowledge } from "../ops/knowledge.js";
import type { LinkMemoriesInput, MergeMemoriesInput, UnlinkMemoriesInput } from "../ops/links.js";
import type {
  ForgetMemoryInput,
  ListMemoriesInput,
  ListMemoryRowsInput,
  MemoryHistoryInput,
  MemoryIdInput,
  MemoryListRow,
  RestoreMemoryVersionInput,
  SaveMemoryInput,
  SaveResult,
  UpdateMemoryInput,
} from "../ops/memory.js";
import type {
  CreateProjectInput,
  ListProjectsInput,
  ProjectOverview,
  ProjectRefInput,
  ProjectSummary,
  UpdateProjectInput,
} from "../ops/projects.js";
import type { ReviewInput, reviewConflict, reviewCounts, reviewPage } from "../ops/reviews.js";
import type { SearchMemoryInput } from "../ops/search.js";
import type {
  GetSessionInput,
  ListSessionRowsInput,
  ListSessionsInput,
  SessionIdInput,
  UpdateSessionInput,
} from "../ops/sessions.js";
import type {
  GetSkillInput,
  ListSkillsInput,
  SearchSkillsInput,
  SetSkillCategoryInput,
  SkillDetail,
  SkillEntry,
  SkillHit,
  SkillInstall,
  SkillList,
  SkillStats,
  SkillVersionInfo,
} from "../ops/skills.js";
import type { EditTopicInput, listTopics, TopicResult } from "../ops/topics.js";
import type { MemoryTraceInput } from "../ops/trace.js";
import type {
  BackupInfo,
  BackupSettingsInput,
  RestoreBackupInput,
} from "../ops-app-only/backup.js";
import type { ClaudePathInput, ClaudeStatus } from "../ops-app-only/claude.js";
import type {
  ApplyConnectionInput,
  ClientStatus,
  ConnectAllInput,
  ConnectInput,
  ConnectionPlan,
  ConnectionResult,
  ConnectionStatus,
  ConnectNext,
  ConnectRun,
  ConnectRunClient,
  ConnectWarning,
  PlannedChange,
} from "../ops-app-only/connect.js";
import type { DocListEntry, DocProjectInput, DocView } from "../ops-app-only/docs.js";
import type { ExportInput } from "../ops-app-only/export.js";
import type { ConfirmImpactInput } from "../ops-app-only/impacts.js";
import type { ImportStatus, OutboundEntry, OutboundLogInput } from "../ops-app-only/import.js";
import type { JobStatus, SessionJobInput } from "../ops-app-only/jobs.js";
import type { DeleteMemoryForeverInput } from "../ops-app-only/memory.js";
import type {
  AttachmentPart,
  MemoryAttachmentPartInput,
  RefreshReferencesInput,
  RestoreLinksInput,
} from "../ops-app-only/memory-references.js";
import type { SkillRefInput, SkillResync } from "../ops-app-only/skills.js";
import type {
  MemoryNeighbours,
  ProjectArc,
  SceneMoon,
  ScenePlanet,
  SpaceScene,
} from "../ops-app-only/space.js";
import type { TopicSettingsInput } from "../ops-app-only/topic-settings.js";
import type {
  ConfigAgent,
  ConnectClient,
  DocAuthor,
  LinkView,
  Memory,
  MemoryDetail,
  MemoryTrace,
  MemoryVersion,
  Project,
  ProjectRamp,
  SearchHit,
  Session,
  SessionDetail,
} from "../types.js";

export type {
  ApplyConnectionInput,
  AttachmentPart,
  BackupConfig,
  BackupInfo,
  BackupSettingsInput,
  ClaudePathInput,
  ClaudeStatus,
  ClientStatus,
  ConfigAgent,
  ConnectAllInput,
  ConnectClient,
  ConnectErrorCode,
  ConnectFailureAction,
  ConnectFailureInfo,
  ConnectInput,
  ConnectionPlan,
  ConnectionResult,
  ConnectionState,
  ConnectionStatus,
  ConnectNext,
  ConnectRun,
  ConnectRunClient,
  ConnectStep,
  ConnectWarning,
  Counts,
  CreateProjectInput,
  DeleteMemoryForeverInput,
  DocAuthor,
  DocCurrent,
  DocListEntry,
  DocProjectInput,
  DocRefInput,
  DocVersionEntry,
  DocView,
  ExportInput,
  ForgetMemoryInput,
  GetSessionInput,
  IgnoredPath,
  IgnorePathInput,
  ImportStatus,
  JobStatus,
  LinkMemoriesInput,
  LinkPathInput,
  LinkPathResult,
  LinkView,
  ListMemoriesInput,
  ListMemoryRowsInput,
  ListProjectsInput,
  ListSessionRowsInput,
  Memory,
  MemoryDetail,
  MemoryHistoryInput,
  MemoryIdInput,
  MemoryListRow,
  MemoryNeighbours,
  MemoryTrace,
  MemoryTraceInput,
  MemoryVersion,
  MergeMemoriesInput,
  ModelHealth,
  MoveDocInput,
  OutboundEntry,
  OutboundLogInput,
  PlannedChange,
  Project,
  ProjectArc,
  ProjectOverview,
  ProjectRamp,
  ProjectRefInput,
  ProjectSummary,
  ReadDocInput,
  RestartResult,
  RestoreBackupInput,
  RestoreDocVersionInput,
  RestoreMemoryVersionInput,
  SaveMemoryInput,
  SaveResult,
  SceneMoon,
  ScenePlanet,
  SearchHit,
  Session,
  SessionDetail,
  SessionDetailView,
  SessionIdInput,
  SessionJobInput,
  SessionRowView,
  SessionView,
  SkillDetail,
  SkillEntry,
  SkillHit,
  SkillInstall,
  SkillList,
  SkillRefInput,
  SkillResync,
  SkillStats,
  SkillVersionInfo,
  SpaceScene,
  SummaryState,
  TopicSettingsInput,
  TopicsConfig,
  UnlinkMemoriesInput,
  UpdateMemoryInput,
  UpdateProjectInput,
  UpdateSessionInput,
  WriteDocInput,
  WriteDocResult,
};

/** The app's search box: the keyword and meaning search Claude has, always across everything. */
export type SearchParams = SearchMemoryInput & { scope?: "all" };

/** For a call that takes nothing. */
export type NoParams = Record<string, never>;

/**
 * Every call the renderer can make. Each maps to one function in ops/ or ops-app-only/, run as
 * the user. To add one: a line here and a row in the method table in host.ts.
 */
export interface HostApi {
  handoff(params: HandoffRequest): Promise<HandoffResults[keyof HandoffResults]>;
  // Memories
  listMemories(params: ListMemoriesInput): Memory[];
  /** Every memory for the List sheet (up to 50,000), newest change first, with a snippet and no body. Active ones, or with `archived: true` archived ones only. */
  listMemoryRows(params: ListMemoryRowsInput): MemoryListRow[];
  /** How many active memories, sessions and projects there are, for the dock. */
  countAll(params: NoParams): Counts;
  getMemory(params: MemoryIdInput): MemoryDetail;
  saveMemory(params: SaveMemoryInput): Promise<SaveResult>;
  /** With `expected_updated_at`, a memory changed since then answers `changed_elsewhere`. */
  updateMemory(params: UpdateMemoryInput): Memory;
  archiveMemory(params: ForgetMemoryInput): Memory;
  restoreMemory(params: MemoryIdInput): Memory;
  memoryHistory(params: MemoryHistoryInput): MemoryVersion[];
  /** Evolutions, references (when recorded and now) and sessions, now or at a version. */
  memoryTrace(params: MemoryTraceInput): MemoryTrace;
  /** Up to 1 MiB of a stored file the memory cited at any version, base64. */
  memoryAttachmentPart(params: MemoryAttachmentPartInput): AttachmentPart;
  /** Re-checks the memory's PRs under the GitHub policy; how many were checked. */
  refreshReferences(params: RefreshReferencesInput): Promise<{ checked: number }>;
  restoreMemoryVersion(params: RestoreMemoryVersionInput): Memory;
  linkMemories(params: LinkMemoriesInput): LinkView;
  unlinkMemories(params: UnlinkMemoriesInput): { removed: number };
  /** The undo of a removal: each link back with its last recorded stamp, not today's. App only. */
  restoreLinks(params: RestoreLinksInput): { restored: number };
  mergeMemories(params: MergeMemoriesInput): Memory;
  maintenanceReport(params: NoParams): ReturnType<typeof maintenanceReport>;
  captureMaintenance(params: NoParams): Promise<ReturnType<typeof maintenanceReport>>;
  repairMaintenance(
    params:
      | { verify: string; reason: string }
      | {
          keep?: string;
          items: { id: string; ax: number; bx: number }[];
        },
  ): ReturnType<typeof maintenanceReport>;
  undoMaintenance(params: { id: number }): ReturnType<typeof maintenanceReport>;
  reviewCounts(params: NoParams): ReturnType<typeof reviewCounts>;
  reviewPage(params: { offset: number; id?: string }): ReturnType<typeof reviewPage>;
  reviewConflict(params: ReviewInput): ReturnType<typeof reviewConflict>;

  // AI: one provider and model for every job. Each change answers with the settings as they are now.
  aiSettings(params: NoParams): AiSettings;
  /** Changing the company turns upkeep off: the user agreed to send memories to the other one. */
  setAi(params: SetAiInput): AiSettings;
  /** Into the operating system's credential store. It is never sent back. */
  setAiKey(params: SetAiKeyInput): AiSettings;
  removeAiKey(params: AiKeyInput): AiSettings;
  /** One tiny request to the chosen model, to show that it works. */
  testAi(params: NoParams): Promise<AiTest>;
  /** Conflict checks and sorting: sends saved memories to the chosen provider. */
  setUpkeep(params: {
    on: boolean;
    expectedProvider?: AiSettings["provider"];
    autonomous?: boolean;
    sorting?: boolean;
  }): AiSettings;
  setCallsPerDay(params: { calls: number | null }): AiSettings;
  /** The newest batch the AI filed and can still be undone, or null. */
  lastSort(params: NoParams): SortBatch | null;
  /** Makes that batch's memories loose again, except any moved since. Returns how many. */
  undoSort(params: { id: string }): { undone: number };
  /** How many finished sessions have a summary, and why the others don't. */
  summaryCoverage(params: NoParams): SummaryCoverage;
  /** Queues every session that needs a summary, whatever its age. Returns how many. */
  summarizeAll(params: NoParams): Promise<number>;
  /** Archived memories only. */
  deleteMemoryForever(params: DeleteMemoryForeverInput): { id: string };

  // Search
  search(params: SearchParams): Promise<SearchHit[]>;

  // Projects
  listProjects(params: ListProjectsInput): ProjectSummary[];
  getProject(params: ProjectRefInput): ProjectOverview;
  createProject(params: CreateProjectInput): Project;
  updateProject(params: UpdateProjectInput): Project;
  archiveProject(params: ProjectRefInput): Project;
  restoreProject(params: ProjectRefInput): Project;
  linkPath(params: LinkPathInput): LinkPathResult;
  unlinkPath(params: LinkPathInput): void;
  listIgnoredPaths(params: NoParams): IgnoredPath[];
  unignorePath(params: IgnorePathInput): void;

  // Documents: real Markdown files in the project's folder.
  /** Every document of a project, recycled ones included, after folding in files changed outside Kepler. `missing`: live, but its file is gone. */
  listDocs(params: DocProjectInput): DocListEntry[];
  /** The current text (after folding in an outside edit) or an earlier `version`, with who wrote it, when, and the file's path. */
  readDoc(params: ReadDocInput): DocView;
  /** With `expected_version`, a document changed since then answers `changed_elsewhere` (`details.current`: a DocCurrent or null). 0 means it must not exist yet. */
  writeDoc(params: WriteDocInput): WriteDocResult;
  /** A document to a .md path, or a folder to a folder path. */
  moveDoc(params: MoveDocInput): { from: string; to: string; moved: number };
  /** To the project's recycle folder. */
  deleteDoc(params: DocRefInput): { path: string; recycledPath: string };
  restoreDoc(params: DocRefInput): { path: string };
  docHistory(params: DocRefInput): DocVersionEntry[];
  restoreDocVersion(params: RestoreDocVersionInput): WriteDocResult;
  /** App only. Removes the project's recycled documents for good. Returns how many. */
  emptyDocRecycle(params: DocProjectInput): { removed: number };

  // Sessions. Each carries `summaryState`, from the job table.
  listSessions(params: ListSessionsInput): SessionView[];
  /** listSessions for the app's timeline: the same filters, and by default every session (up to 50,000). */
  listSessionRows(params: ListSessionRowsInput): SessionRowView[];
  getSession(params: GetSessionInput): SessionDetailView;
  updateSession(params: UpdateSessionInput): SessionDetailView;
  archiveSession(params: SessionIdInput): SessionView;
  restoreSession(params: SessionIdInput): SessionView;

  // Background work
  jobStatus(params: NoParams): JobStatus;
  /** Puts every failed job back in the queue. Returns how many. */
  retryFailedJobs(params: NoParams): number;
  /** Re-queues the session's failed summary, or queues one. */
  retrySummary(params: SessionJobInput): void;
  /** Summarizes the whole transcript again; the old summary stays in the memory's history. */
  summarizeAgain(params: SessionJobInput): void;
  /** While paused the worker runs no summaries; embeddings and captures go on. */
  setSummariesPaused(params: { paused: boolean }): void;
  /** Whether `claude` is found and signed in (`claude auth status`, no request, no email or org). Reads only. */
  claudeStatus(params: NoParams): Promise<ClaudeStatus>;
  /** Remembers where `claude.exe` is (`summarizer.claudePath`), chosen by the user; null forgets it. */
  setClaudePath(params: ClaudePathInput): void;

  // Connecting Claude
  /** What connecting or disconnecting a client would change, as diffs. Writes nothing. */
  planConnection(params: ConnectInput): Promise<ConnectionPlan>;
  /**
   * Writes a plan, all of it or none. A config file that changed since the plan answers
   * `config_changed`; a plan that is gone `not_found`. Waits for a connect already running.
   * Every failure carries `details: ConnectFailureInfo` (code, action, path) and one plain sentence.
   */
  applyConnection(params: ApplyConnectionInput): Promise<ConnectionResult>;
  /** The paragraph to paste into Claude Desktop's personal preferences (Desktop does not show the MCP instructions to the model). */
  desktopInstructions(params: NoParams): string;
  /**
   * The one tap: connects Claude Code and Claude Desktop (each when it is on this PC; `clients`
   * names others, such as Codex), with backups, then checks each for real. Returns at once with
   * the run; its progress comes as `connectRun` events and from `connectRun`. While one runs, this
   * returns that run and starts nothing.
   */
  connectAll(params: ConnectAllInput): Promise<ConnectRun>;
  /** The one-tap run in progress, or the last one in this app session; null when there was none. */
  connectRun(params: NoParams): ConnectRun | null;
  /**
   * Each client: on this PC, and connected only when its config is as this build writes it (or
   * this build can't tell) and its last check in this app session, if any, passed. Plus Git Bash
   * and whether Claude Desktop is running.
   */
  connectionStatus(params: NoParams): Promise<ConnectionStatus>;
  /**
   * After an app update: repairs, without a tap, the clients whose entries point into this install
   * or this data folder and whose plan changes only Kepler's own entries. Null when there was nothing
   * to repair that way (the chip then offers the tap). Never in a development build.
   */
  repairConnections(params: NoParams): Promise<ConnectRun | null>;
  /** Claude Desktop is running (found by its executable's path, never by name alone). */
  claudeDesktopRunning(params: NoParams): Promise<boolean>;
  /**
   * Ends exactly Claude Desktop's processes, starts it again and checks it came back. Not restarted:
   * `reason` not_running, refused, cant_start, not_closed or not_back (see RestartResult).
   */
  restartClaudeDesktop(params: NoParams): Promise<RestartResult>;

  // Backups, export and the search model
  /** Copies the database into the backups folder (SQLite's backup API) and keeps the newest N. */
  backupNow(params: NoParams): Promise<{ path: string }>;
  /** The backups, newest first. */
  listBackups(params: NoParams): BackupInfo[];
  /**
   * Replaces the database with one of the listed backups, after backing up the current state
   * (`safetyBackup`). While it runs, other calls wait. When it is done, `changes` reports every
   * table as changed (`rowId` "*"): fetch everything again. `conflict` means another process held the
   * database; nothing changed.
   */
  restoreBackup(params: RestoreBackupInput): Promise<{ safetyBackup: string }>;
  /** Whether a restore is running now. Answered at once, without waiting for it (G-26). */
  restoreRunning(params: NoParams): boolean;
  /** One Markdown file per memory plus kepler-export.json, into `dir`. Returns how many files. */
  exportEverything(params: ExportInput): { files: number };
  /** Whether the search model on disk is whole: "ok", "missing" or "corrupt" (repair: `kepler model download --force`). */
  modelStatus(params: NoParams): Promise<ModelHealth>;
  /**
   * Downloads the search model (about 130 MB, from Hugging Face; logged in network.log), replacing a
   * damaged copy, then starts the worker so waiting memories get their meaning-vectors. Returns "ok".
   */
  downloadModel(params: NoParams): Promise<ModelHealth>;
  /**
   * How far the running download is, in bytes of the files started so far (`total` grows as files
   * start). `running` false: none. Survives leaving Settings: the download lives in the host.
   */
  modelDownloadProgress(params: NoParams): { running: boolean; loaded: number; total: number };
  /** Stops the running download; its call then fails with "The download was cancelled." */
  cancelModelDownload(params: NoParams): void;
  /** Daily backup on or off, and how many to keep (config.json). */
  getBackupSettings(params: NoParams): BackupConfig;
  setBackupSettings(params: BackupSettingsInput): BackupConfig;
  /** Whether agents may name topics (topic_edit new and rename); off by default. App-only. */
  getTopicSettings(params: NoParams): TopicsConfig;
  setTopicSettings(params: TopicSettingsInput): TopicsConfig;

  // Import history and what leaves this PC
  /** When the last sweep ran, how many sessions are imported and summarized, and how many older ones `importBacklog` would queue. Reads only. */
  importStatus(params: NoParams): ImportStatus;
  /**
   * What `kepler import` does after you agree: records when automatic summaries began, copies the
   * transcripts, and queues a slow background summary for each finished session from the last 30 days
   * that has none. Returns how many it queued.
   */
  importBacklog(params: NoParams): Promise<number>;
  /** Copies new and grown Claude Code transcripts now. `waiting`: copies a busy worker or an unreadable file left undone. */
  scanNow(params: NoParams): Promise<{ copied: number; waiting: number }>;
  /** The last `limit` (default 20) lines of the network log (<data>\logs\network.log), newest first: each Claude run that writes a summary and the model download. */
  outboundLog(params: OutboundLogInput): OutboundEntry[];

  // The space
  /**
   * Everything the window draws, computed from the live data: one orbit per project, planets in
   * six size tiers, moons in rings by kind around their body. Reads only.
   */
  spaceScene(params: NoParams): SpaceScene;
  listTopics(params: Parameters<typeof listTopics>[2]): ReturnType<typeof listTopics>;
  knowledge(params: Parameters<typeof knowledge>[2]): ReturnType<typeof knowledge>;
  /** "Still true" for an item under "Possibly out of date", at the versions shown. App only. */
  confirmImpact(params: ConfirmImpactInput): { confirmed: true };
  editTopic(params: EditTopicInput): TopicResult;
  /** What the scene can light around a memory: explicit links both ways, and up to 6 similar in meaning. Reads only. */
  memoryNeighbours(params: MemoryIdInput): MemoryNeighbours;

  // Skills: what the user's coding agents have installed. Only opt-in skill sharing writes to personal folders.
  /** Skills by name, without their text. Removed ones (no agent has them now) only with `include_removed`. */
  listSkills(params: ListSkillsInput): SkillList;
  /** One skill: its text, installs and version history. */
  getSkill(params: GetSkillInput): SkillDetail;
  /** Keywords, plus meaning once the search model is loaded in the host. */
  searchSkills(params: SearchSkillsInput): Promise<SkillHit[]>;
  /** Sets the user's category, or with `clear` hands the skill back to the automatic sort (queues a job). */
  setSkillCategory(params: SetSkillCategoryInput): SkillEntry;
  skillStats(params: NoParams): SkillStats;
  /** Rescans every agent's skill folders now. */
  skillSharing(params: { action: ShareMode | "status" | "sync" }): Promise<ShareStatus>;
  resyncSkills(params: NoParams): Promise<SkillResync>;
  /** Sorts every installed skill again with the local model; a chosen category stays. Returns how many jobs it queued. */
  recategorizeAllSkills(params: NoParams): { queued: number };
  archiveSkill(params: SkillRefInput): { id: string };
  restoreSkill(params: SkillRefInput): { id: string };
  /** Only for a skill no agent has any more; anything else is refused. */
  deleteSkillForever(params: SkillRefInput): { id: string };
}
export type HostMethod = keyof HostApi;

export interface HostRequest<M extends HostMethod = HostMethod> {
  id: number;
  method: M;
  params: Parameters<HostApi[M]>[0];
}

/** Why a call failed, beyond its message. `details` is set for `changed_elsewhere`: `{ current: Memory }`, or for a document `{ current: DocCurrent | null }`. `config_changed` means a Claude config file changed after the plan. */
export type HostResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; code?: string; details?: unknown };

export interface Change {
  tbl: string;
  rowId: string;
  op: "insert" | "update" | "delete";
}

/** Pushed by the host whenever anything in the database changed, from any process. */
export interface ChangesEvent {
  event: "changes";
  changes: Change[];
}

/** Pushed by the host whenever the one-tap connect (or a repair) moves on: the whole run. */
export interface ConnectRunEvent {
  event: "connectRun";
  run: ConnectRun;
}

export type HostMessage = HostResponse | ChangesEvent | ConnectRunEvent;

/** Why the host can't serve the app (the recovery screen). */
export type { HostProblem, HostProblemKind } from "./recovery.js";
