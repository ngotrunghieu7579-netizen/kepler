// The core of the app's back-end host: answers RPC calls and reports changes.
// No Electron here; host/index.ts wires it to Electron's utilityProcess.
// Nothing here throws: a host that dies leaves the window blank, so errors become
// error responses or go to onError, and the next poll tries again.
import { ZodError } from "zod";
import { setUpkeep, syncUpkeep } from "../ai/upkeep.js";
import { DESKTOP_PREFERENCES_TEXT } from "../briefing/guidance.js";
import { syncDelegations } from "../capture/capture.js";
import { queueClaudeChildren, SWEEP_EVERY_MS } from "../capture/sweep.js";
import {
  claudeDesktopRunning,
  type DesktopProcessDeps,
  restartClaudeDesktop,
} from "../connect/desktop-process.js";
import { ConnectFailure } from "../connect/errors.js";
import { changesAfter, latestChangeId, pruneChangeLog } from "../db/change-log.js";
import type { Store } from "../db/open.js";
import { DOC_WATCH_DEBOUNCE_MS, watchDocs } from "../docs/watch.js";
import {
  type DownloadOptions,
  type DownloadProgress,
  downloadErrorSentence,
  downloadModel,
  type ModelHealth,
  removeModelFiles,
  verifyModelAsync,
  warmEmbedder,
} from "../embed/model.js";
import { KeplerError } from "../errors.js";
import { workerAlive } from "../jobs/state.js";
import {
  detailWithSummaryState,
  withGists,
  withSummaryState,
  withSummaryStates,
} from "../jobs/summary-state.js";
import { appendLog } from "../logs.js";
import {
  captureMaintenance,
  maintenanceReport,
  repairMaintenance,
  undoMaintenance,
} from "../maintenance/library.js";
import { countAll } from "../ops/counts.js";
import {
  deleteDoc,
  docHistory,
  moveDoc,
  restoreDoc,
  restoreDocVersion,
  writeDoc,
} from "../ops/docs.js";
import { linkPath, listIgnoredPaths, unignorePath, unlinkPath } from "../ops/folders.js";
import { knowledge } from "../ops/knowledge.js";
import { linkMemories, mergeMemories, unlinkMemories } from "../ops/links.js";
import {
  forgetMemory,
  getMemoryDetail,
  listMemories,
  listMemoryRows,
  memoryHistory,
  restoreMemory,
  restoreMemoryVersion,
  saveMemory,
  updateMemory,
} from "../ops/memory.js";
import {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  restoreProject,
  updateProject,
} from "../ops/projects.js";
import { reviewConflict, reviewCounts, reviewPage } from "../ops/reviews.js";
import { searchMemory } from "../ops/search.js";
import {
  archiveSession,
  getSession,
  listSessionRows,
  listSessions,
  restoreSession,
  updateSession,
} from "../ops/sessions.js";
import { getSkill, listSkills, searchSkills, setSkillCategory, skillStats } from "../ops/skills.js";
import { editTopic, listTopics } from "../ops/topics.js";
import { memoryTrace } from "../ops/trace.js";
import {
  aiSettings,
  removeAiKey,
  setAi,
  setAiKey,
  setCallsPerDay,
  setUpkeepInput,
  testAi,
} from "../ops-app-only/ai.js";
import {
  backupIfDue,
  backupNow,
  backupSettings,
  listBackups,
  restoreBackup,
  setBackupSettings,
} from "../ops-app-only/backup.js";
import { claudeStatus, setClaudePath } from "../ops-app-only/claude.js";
import {
  applyConnection,
  applyConnectionInput,
  asConnectCall,
  type ConnectRun,
  type ConnectRunner,
  type ConnectRunnerOptions,
  connectAllInput,
  connectInput,
  createConnectRunner,
  planConnection,
} from "../ops-app-only/connect.js";
import {
  emptyDocRecycle,
  listProjectDocs,
  readProjectDoc,
  reindexDocs,
  reindexDocsBySlug,
} from "../ops-app-only/docs.js";
import { exportEverything } from "../ops-app-only/export.js";
import { FILE_CHECK_EVERY_MS, queueFileChecks } from "../ops-app-only/file-checks.js";
import { handoff } from "../ops-app-only/handoffs.js";
import { confirmImpact } from "../ops-app-only/impacts.js";
import { importBacklog, importStatus, outboundLog, scanNow } from "../ops-app-only/import.js";
import {
  jobStatus,
  pausedInput,
  retryFailedJobs,
  retrySummary,
  setSummariesPaused,
  summarizeAgain,
} from "../ops-app-only/jobs.js";
import { deleteMemoryForever } from "../ops-app-only/memory.js";
import {
  memoryAttachmentPart,
  refreshReferences,
  restoreLinks,
} from "../ops-app-only/memory-references.js";
import {
  archiveSkill,
  deleteSkillForever,
  recategorizeAllSkills,
  restoreSkill,
  resyncSkills,
} from "../ops-app-only/skills.js";
import { memoryNeighbours, spaceScene } from "../ops-app-only/space.js";
import { setTopicSettings, topicSettings } from "../ops-app-only/topic-settings.js";
import { plainError } from "../plain-errors.js";
import { createSkillSharing } from "../skills/share.js";
import { listSkillSources, pluginWatchTargets, type SkillSource } from "../skills/sources.js";
import {
  hasCandidate,
  type SourceSyncReport,
  sourcesLinkedInto,
  syncSkillSource,
  syncSkills,
} from "../skills/sync.js";
import { SKILL_WATCH_DEBOUNCE_MS, watchSkills } from "../skills/watch.js";
import { lastSort, undoSort } from "../sorting/batches.js";
import { summarizeAll, summaryCoverage } from "../summarize/coverage.js";
import type { Change, HostApi, HostMethod, HostRequest, HostResponse } from "./protocol.js";

/** Everything the app does is done as the user. */
const CALLER = "user";

export interface Host {
  handle(request: HostRequest): Promise<HostResponse>;
  /** Changes since the last poll, from any process, including this one. */
  pollChanges(): Change[];
  pruneChanges(): number;
  /** Stops the folder watcher. The timers never keep the process alive. */
  close(): void;
}

export interface HostOptions {
  /** Called with errors from polling, pruning and the model warm-up, which never throw. */
  onError?: (error: Error) => void;
  /**
   * Starts the background worker if there is something it can run, and says whether it did. The
   * host throttles it, and only a start (or an answer of `undefined`) uses up the throttle.
   */
  kickWorker?: () => boolean | undefined;
  /**
   * How often to check for runnable jobs when nothing was written, so a job queued by another
   * process (a hook, the MCP server) never waits for the next write here. Off when unset.
   */
  kickCheckMs?: number;
  /** The clock for the kick throttle; tests inject one. */
  now?: () => number;
  /** Load the embedding model in the background after this long, if it is on disk. Off when unset. */
  warmUpDelayMs?: number;
  /** Loads the model; tests inject one. Defaults to loading the real model if its files are present. */
  warmUp?: (dataDir: string) => Promise<void>;
  /** Downloads the model into the data folder; tests inject one. Defaults to the real download. */
  downloadModel?: (dataDir: string, options?: DownloadOptions) => Promise<void>;
  /**
   * Installs the search model by itself, `delayMs` after the host starts. One that is missing, cut
   * short or damaged is downloaded again; a failure (offline, say)
   * is logged and tried again `retryMs` later. Nothing is asked: the app has no download button.
   * Off when unset, so tests and development builds never reach Hugging Face by themselves.
   */
  models?: {
    delayMs: number;
    retryMs: number;
  };
  /**
   * What Claude's configs get pointed at when the app connects them. The renderer never names a
   * program or a path. Without it, connecting from the app answers an error.
   */
  connect?: ConnectTarget;
  /**
   * The automatic backup: once after `delayMs`, then every `checkMs`, a backup is made when daily
   * backups are on and the newest is over 24 hours old. Off when unset.
   */
  backups?: { delayMs: number; checkMs: number };
  /** Where Claude Code keeps its transcripts, for Scan now and the import. Default: `<claude home>/projects`; tests pass a temporary one. */
  projectsDir?: string;
  /**
   * Watches the projects folder and re-indexes documents changed outside Kepler; also re-indexes
   * every project once, `scanDelayMs` after the host starts (files changed while the app was
   * closed). Off when unset.
   */
  docs?: { scanDelayMs: number; debounceMs?: number };
  /**
   * The skill library: one sync `scanDelayMs` after the host starts (it makes candidates but
   * confirms nothing as missing), a watcher per skill folder (`debounceMs`, default 2 s) that
   * scans only the source that changed, and a stat-only rescan of every source every `everyMs`
   * (default 5 minutes). The worker is kicked only after a sync that queued jobs. Off when unset.
   */
  skills?: {
    scanDelayMs: number;
    debounceMs?: number;
    everyMs?: number;
    /** The environment the sources are listed from. Default: the process environment. */
    env?: Record<string, string | undefined>;
    /** After a watched scan leaves a not-seen install, one more scan of that source this much later (default 12 s). */
    followUpMs?: number;
    /** The clock the sync uses (tests move it past the 10 s the removal rule waits). */
    now?: () => Date;
  };
  /**
   * Finds, ends and starts Claude Desktop's processes, for Restart Claude Desktop. No default: only
   * the app's host wires the real ones (host/index.ts), so tests never touch a real process.
   */
  desktopProcess?: DesktopProcessDeps;
  /** Called whenever the one-tap connect (or a repair) moves on; the app pushes it to the window. */
  onConnectRun?: (run: ConnectRun) => void;
  /** Replaces parts of the one-tap connect (the checks, the `claude` lookup), for tests. */
  connectRunner?: Partial<Omit<ConnectRunnerOptions, "store" | "target" | "onChange">>;
}

export interface ConnectTarget {
  /** The `kepler.js` the clients run. */
  keplerJs: string;
  /** The program Claude starts: a real Node, or the installed app's Kepler.exe with `electronAsNode`. */
  nodeExe: string;
  /** `nodeExe` is Kepler.exe: the configs set ELECTRON_RUN_AS_NODE=1 so it acts as Node. */
  electronAsNode?: boolean;
  /** Claude's config folders and `claude`. Default: the process environment (tests pass temporary ones). */
  env?: Record<string, string | undefined>;
}

/** "That request wasn't valid (keep: Too small: expected number to be >=1)." */
function zodSentence(error: ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "That request wasn't valid.";
  const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  return `That request wasn't valid (${where}${issue.message.replace(/\.$/, "")}).`;
}

interface Download {
  promise: Promise<void>;
  progress: DownloadProgress;
  abort: AbortController;
}

/** Model downloads in progress, by data folder. */
const downloads = new Map<string, Download>();

/**
 * Installs the search model if it isn't whole on disk: the download behind first-run setup and
 * the host's automatic install. One download at a time per data folder; a second call waits for
 * the first. Afterwards the waiting jobs run and the model loads.
 */
async function installSearchModel({
  store,
  kick,
  download,
  warm,
}: Pick<Context, "store" | "kick" | "download" | "warm">): Promise<ModelHealth> {
  const dataDir = store.dataDir;
  if ((await verifyModelAsync(dataDir)) === "ok") return "ok";
  // One download at a time per data folder; a second click (or a return to Settings) waits for the first.
  let running = downloads.get(dataDir);
  if (!running) {
    const abort = new AbortController();
    const entry: Download = {
      progress: { loaded: 0, total: 0 },
      abort,
      promise: Promise.resolve(),
    };
    entry.promise = (async () => {
      // A damaged copy goes first, only its own folder.
      if ((await verifyModelAsync(dataDir)) === "corrupt") removeModelFiles(dataDir);
      try {
        await download(dataDir, {
          signal: abort.signal,
          onProgress: (p) => {
            entry.progress = p;
          },
        });
      } catch (error) {
        // A cut-off download leaves files with no manifest, which would pass as whole: remove
        // them, so the next try starts clean.
        removeModelFiles(dataDir);
        throw new KeplerError("invalid", downloadErrorSentence(error));
      }
    })().finally(() => downloads.delete(dataDir));
    running = entry;
    downloads.set(dataDir, entry);
  }
  await running.promise;
  const health = await verifyModelAsync(dataDir);
  if (health !== "ok") {
    throw new KeplerError(
      "invalid",
      "The search model downloaded, but its files don't check out. Try again.",
    );
  }
  kick({ force: true }); // the memories waiting for meaning-vectors can run now
  warm(dataDir); // so the first search by meaning isn't the slow one (G-7)
  return health;
}

/** The background worker is kicked at most this often. */
const KICK_INTERVAL_MS = 30_000;

/** The app host looks for runnable jobs this often. */
export const KICK_CHECK_MS = 2_000;

/** The app host starts installing missing models this long after it starts (after the warm-up). */
export const MODEL_INSTALL_DELAY_MS = 8_000;
/** A failed automatic install (offline, say) is tried again this much later. */
export const MODEL_INSTALL_RETRY_MS = 10 * 60 * 1000;

/** The app host warms the embedding model this long after it starts. */
export const WARM_UP_DELAY_MS = 5_000;

/** The app host re-indexes every project's documents this long after it starts. */
export const DOC_SCAN_DELAY_MS = 3_000;

/** The app host syncs the skill library this long after it starts (after the model warm-up). */
export const SKILL_SCAN_DELAY_MS = 10_000;
/** The stat-only rescan of every skill source, whatever the watchers saw. */
export const SKILL_SCAN_EVERY_MS = 5 * 60 * 1000;
/**
 * A watched scan that leaves an install not seen is followed by one more scan of that source this
 * much later, just past the 10 s the removal rule waits, so a removal is confirmed within seconds.
 */
export const SKILL_FOLLOW_UP_MS = 12_000;

/** The automatic backup is checked this long after the host starts, then every hour. */
export const BACKUP_DELAY_MS = 20_000;
export const BACKUP_CHECK_MS = 60 * 60 * 1000;

/** What `changes` reports after a restore: every table, no single row. */
const ALL_TABLES = [
  "handoff",
  "memory",
  "project",
  "project_path",
  "session",
  "document",
  "link",
  "skill",
  "skill_install",
];

interface Context {
  sharing: ReturnType<typeof createSkillSharing>;
  refreshSkillWatch?: () => void;
  store: Store;
  /** The environment the skill folders are listed from (HostOptions.skills.env). */
  skillsEnv: Record<string, string | undefined>;
  connect?: ConnectTarget;
  projectsDir?: string;
  /**
   * Asks for the background worker to run; call after a write that queued jobs. Throttled, unless
   * `force` (the user is waiting for the job).
   */
  kick: (options?: { force?: boolean }) => void;
  /**
   * Runs a call that replaces the whole database. Every other call waits until it is done, and
   * afterwards the renderer is told that every table changed.
   */
  replacingDatabase: <T>(run: () => Promise<T>) => Promise<T>;
  /** Whether a call that replaces the database is running. */
  restoring: () => boolean;
  /** Downloads the search model into a data folder. */
  download: (dataDir: string, options?: DownloadOptions) => Promise<void>;
  /** Loads the model in the background after a download; never throws. */
  warm: (dataDir: string) => void;
  /** The one-tap connect, its status and the repair. */
  connector: ConnectRunner;
  desktopProcess?: DesktopProcessDeps;
}

type MethodTable = {
  [M in HostMethod]: (
    ctx: Context,
    params: Parameters<HostApi[M]>[0],
  ) => ReturnType<HostApi[M]> | Awaited<ReturnType<HostApi[M]>>;
};

/** Wraps an op that can queue a job: the worker is asked to start once it succeeds. */
function queuesJobs<P, R>(op: (ctx: Context, params: P) => R): (ctx: Context, params: P) => R {
  return (ctx, params) => {
    const result = op(ctx, params);
    ctx.kick();
    return result;
  };
}

/**
 * One row per HostApi method, each one op run as the user. The type makes a missing row a
 * compile error, and HOST_METHODS (below) is what the tests walk.
 */
const methods: MethodTable = {
  handoff: async ({ store }, p) => handoff(store, p),
  // Memories
  listMemories: ({ store }, p) => listMemories(store, CALLER, p),
  listMemoryRows: ({ store }, p) => listMemoryRows(store, CALLER, p),
  countAll: ({ store }) => countAll(store, CALLER),
  getMemory: ({ store }, p) => getMemoryDetail(store, CALLER, p),
  // The host never loads the embedding model to save (a cold load would outlast the RPC timeout):
  // title check only, then a detached worker embeds the new memory.
  saveMemory: async ({ store, kick }, p) => {
    const result = await saveMemory(store, CALLER, p, { vectorCheck: false });
    if (result.status === "saved") kick();
    return result;
  },
  updateMemory: queuesJobs(({ store }, p) => updateMemory(store, CALLER, p)),
  archiveMemory: queuesJobs(({ store }, p) => forgetMemory(store, CALLER, p)),
  restoreMemory: queuesJobs(({ store }, p) => restoreMemory(store, CALLER, p)),
  memoryHistory: ({ store }, p) => memoryHistory(store, CALLER, p),
  // Outside any MCP call scope, so local files are checked: they are the user's own.
  memoryTrace: ({ store }, p) => memoryTrace(store, CALLER, p),
  memoryAttachmentPart: ({ store }, p) => memoryAttachmentPart(store, p),
  refreshReferences: async ({ store }, p) => refreshReferences(store, p),
  restoreMemoryVersion: queuesJobs(({ store }, p) => restoreMemoryVersion(store, CALLER, p)),
  linkMemories: ({ store }, p) => linkMemories(store, CALLER, p),
  unlinkMemories: ({ store }, p) => unlinkMemories(store, CALLER, p),
  restoreLinks: ({ store }, p) => restoreLinks(store, CALLER, p),
  aiSettings: ({ store }) => aiSettings(store),
  setAi: queuesJobs(({ store }, p) => setAi(store, p)),
  setAiKey: queuesJobs(({ store }, p) => setAiKey(store, p)),
  removeAiKey: ({ store }, p) => removeAiKey(store, p),
  testAi: ({ store }) => testAi(store),
  setUpkeep: queuesJobs(({ store }, p) => {
    const choice = setUpkeepInput.parse(p);
    setUpkeep(store, choice.on, choice.autonomous, choice.sorting, choice.expectedProvider);
    return aiSettings(store);
  }),
  setCallsPerDay: queuesJobs(({ store }, p) => setCallsPerDay(store, p)),
  lastSort: ({ store }) => lastSort(store),
  undoSort: ({ store }, p) => undoSort(store, p),
  summaryCoverage: ({ store }) => summaryCoverage(store),
  summarizeAll: async ({ store, kick }) => {
    const queued = await summarizeAll(store);
    kick({ force: true });
    return queued;
  },
  maintenanceReport: ({ store }) => store.db.transaction(() => maintenanceReport(store))(),
  captureMaintenance: async ({ store }) => {
    await backupNow(store, { prune: false, verify: true });
    return captureMaintenance(store);
  },
  repairMaintenance: ({ store }, p) => repairMaintenance(store, p),
  undoMaintenance: queuesJobs(({ store }, p) => undoMaintenance(store, p)),
  reviewCounts: ({ store }) => reviewCounts(store),
  reviewPage: ({ store }, p) => store.db.transaction(() => reviewPage(store, p))(),
  reviewConflict: queuesJobs(({ store }, p) => reviewConflict(store, CALLER, p)),
  mergeMemories: queuesJobs(({ store }, p) => mergeMemories(store, CALLER, p)),
  deleteMemoryForever: ({ store }, p) => deleteMemoryForever(store, p),

  // Search never waits for the model: meaning-based hits join in once it is loaded.
  search: ({ store }, p) => searchMemory(store, CALLER, p, { vectors: "if-loaded" }),

  // Projects
  listProjects: ({ store }, p) => listProjects(store, CALLER, p),
  getProject: ({ store }, p) => getProject(store, CALLER, p),
  createProject: ({ store }, p) => createProject(store, CALLER, p),
  updateProject: ({ store }, p) => updateProject(store, CALLER, p),
  archiveProject: ({ store }, p) => archiveProject(store, CALLER, p),
  restoreProject: ({ store }, p) => restoreProject(store, CALLER, p),
  linkPath: ({ store }, p) => linkPath(store, CALLER, p),
  unlinkPath: ({ store }, p) => unlinkPath(store, CALLER, p),
  listIgnoredPaths: ({ store }) => listIgnoredPaths(store, CALLER),
  unignorePath: ({ store }, p) => unignorePath(store, CALLER, p),

  // Documents. Listing and opening fold in files changed outside Kepler first.
  listDocs: queuesJobs(({ store }, p) => listProjectDocs(store, p)),
  readDoc: queuesJobs(({ store }, p) => readProjectDoc(store, p)),
  writeDoc: queuesJobs(({ store }, p) => writeDoc(store, CALLER, p)),
  moveDoc: ({ store }, p) => moveDoc(store, CALLER, p),
  deleteDoc: ({ store }, p) => deleteDoc(store, CALLER, p),
  restoreDoc: queuesJobs(({ store }, p) => restoreDoc(store, CALLER, p)),
  docHistory: ({ store }, p) => docHistory(store, CALLER, p),
  restoreDocVersion: queuesJobs(({ store }, p) => restoreDocVersion(store, CALLER, p)),
  emptyDocRecycle: ({ store }, p) => emptyDocRecycle(store, p),

  // Sessions
  listSessions: ({ store }, p) => withSummaryStates(store.db, listSessions(store, CALLER, p)),
  listSessionRows: ({ store }, p) =>
    withGists(store.db, withSummaryStates(store.db, listSessionRows(store, CALLER, p))),
  // Opening a session with no summary queues one.
  getSession: queuesJobs(({ store }, p) =>
    detailWithSummaryState(store.db, getSession(store, CALLER, p)),
  ),
  updateSession: queuesJobs(({ store }, p) =>
    detailWithSummaryState(store.db, updateSession(store, CALLER, p)),
  ),
  archiveSession: ({ store }, p) => withSummaryState(store.db, archiveSession(store, CALLER, p)),
  restoreSession: ({ store }, p) => withSummaryState(store.db, restoreSession(store, CALLER, p)),

  // Background work
  // The installed app (Kepler.exe as Node) counts only its own kepler.js as connected.
  jobStatus: ({ store, connect }) =>
    jobStatus(store, { installedKeplerJs: connect?.electronAsNode ? connect.keplerJs : undefined }),
  retryFailedJobs: queuesJobs(({ store }) => retryFailedJobs(store)),
  retrySummary: queuesJobs(({ store }, p) => retrySummary(store, p)),
  summarizeAgain: queuesJobs(({ store }, p) => summarizeAgain(store, p)),
  setSummariesPaused: queuesJobs(({ store }, p) =>
    setSummariesPaused(store, pausedInput.parse(p).paused),
  ),
  claudeStatus: ({ store, connect }) => claudeStatus(store, { env: connect?.env }),
  setClaudePath: ({ store }, p) => setClaudePath(store, p),

  // Connecting Claude
  // Every failure of these calls arrives as a code and one plain sentence; the detail is logged.
  planConnection: ({ store, connect }, p) =>
    asConnectCall(store.dataDir, "plan", () => {
      if (!connect) throw new ConnectFailure("no_runtime", "No Memento.exe or Node.js was found.");
      return planConnection({ ...connectInput.parse(p), ...connect, dataDir: store.dataDir });
    }),
  applyConnection: ({ store }, p) =>
    asConnectCall(store.dataDir, "apply", () =>
      applyConnection(applyConnectionInput.parse(p).token, { store }),
    ),
  connectAll: ({ store, connector }, p) =>
    asConnectCall(store.dataDir, "connectAll", () => connector.start(connectAllInput.parse(p))),
  connectRun: ({ connector }) => connector.current(),
  connectionStatus: ({ connector }) => connector.status(),
  // Only the installed app (Kepler.exe as Node) repairs without a tap.
  repairConnections: ({ connector, connect }) =>
    connector.repair({ packaged: connect?.electronAsNode === true }),
  claudeDesktopRunning: ({ desktopProcess, connect }) =>
    desktopProcess ? claudeDesktopRunning(desktopProcess, connect?.env) : false,
  restartClaudeDesktop: ({ desktopProcess, connect }) =>
    desktopProcess
      ? restartClaudeDesktop(desktopProcess, connect?.env)
      : { restarted: false, reason: "refused" },
  desktopInstructions: () => DESKTOP_PREFERENCES_TEXT,

  // Backups, export and the search model
  backupNow: ({ store }) => backupNow(store),
  listBackups: ({ store }) => listBackups(store.dataDir),
  restoreBackup: (ctx, p) => ctx.replacingDatabase(() => restoreBackup(ctx.store, p)),
  restoreRunning: (ctx) => ctx.restoring(),
  exportEverything: ({ store }, p) => exportEverything(store, p),
  // Never a 120 MB hash on this process's loop: streamed, and remembered until a file changes.
  modelStatus: ({ store }) => verifyModelAsync(store.dataDir),
  downloadModel: (ctx) => installSearchModel(ctx),
  modelDownloadProgress: ({ store }) => {
    const running = downloads.get(store.dataDir);
    return running
      ? { running: true, ...running.progress }
      : { running: false, loaded: 0, total: 0 };
  },
  cancelModelDownload: ({ store }) => {
    downloads.get(store.dataDir)?.abort.abort();
  },
  getBackupSettings: ({ store }) => backupSettings(store),
  setBackupSettings: ({ store }, p) => setBackupSettings(store, p),
  getTopicSettings: ({ store }) => topicSettings(store),
  setTopicSettings: ({ store }, p) => setTopicSettings(store, p),

  // Import history and what leaves this PC
  importStatus: ({ store }) => importStatus(store),
  importBacklog: async ({ store, projectsDir, kick }) => {
    const queued = await importBacklog(store, { projectsDir });
    if (queued > 0) kick();
    return queued;
  },
  scanNow: ({ store, projectsDir }) => scanNow(store, { projectsDir }),
  outboundLog: ({ store }, p) => outboundLog(store, p),

  // The space
  spaceScene: ({ store }) => spaceScene(store),
  listTopics: ({ store }, p) => listTopics(store, CALLER, p),
  knowledge: ({ store }, p) => knowledge(store, CALLER, p),
  confirmImpact: ({ store }, p) => confirmImpact(store, CALLER, p),
  editTopic: ({ store }, p) => editTopic(store, CALLER, p),
  memoryNeighbours: ({ store }, p) => memoryNeighbours(store, p.id),

  // Skills
  listSkills: ({ store }, p) => listSkills(store, CALLER, p),
  getSkill: ({ store }, p) => getSkill(store, CALLER, p),
  searchSkills: ({ store }, p) => searchSkills(store, CALLER, p, { vectors: "if-loaded" }),
  setSkillCategory: queuesJobs(({ store }, p) => setSkillCategory(store, CALLER, p)),
  skillStats: ({ store }) => skillStats(store, CALLER),
  skillSharing: async ({ sharing, store, kick, skillsEnv, refreshSkillWatch }, p) => {
    const result = await sharing.request(p.action);
    if (result.mode !== "off" && (p.action === "sync" || p.action === "automatic")) {
      refreshSkillWatch?.();
      const report = await resyncSkills(store, { env: skillsEnv });
      if (report.jobsQueued > 0) kick();
    }
    return result;
  },
  resyncSkills: async ({ store, kick, skillsEnv }) => {
    const report = await resyncSkills(store, { env: skillsEnv });
    if (report.jobsQueued > 0) kick();
    return report;
  },
  recategorizeAllSkills: queuesJobs(({ store }) => recategorizeAllSkills(store)),
  archiveSkill: ({ store }, p) => archiveSkill(store, p),
  restoreSkill: ({ store }, p) => restoreSkill(store, p),
  deleteSkillForever: ({ store }, p) => deleteSkillForever(store, p),
};

/** Every method the host answers. */
export const HOST_METHODS = Object.keys(methods) as HostMethod[];

export function createHost(
  store: Store,
  {
    onError = () => {},
    kickWorker,
    kickCheckMs,
    now = Date.now,
    warmUpDelayMs,
    warmUp = warmEmbedder,
    downloadModel: download = downloadModel,
    models,
    connect,
    backups,
    projectsDir,
    docs,
    skills,
    desktopProcess,
    onConnectRun,
    connectRunner,
  }: HostOptions = {},
): Host {
  let lastKick = Number.NEGATIVE_INFINITY;
  const kick = ({ force = false }: { force?: boolean } = {}) => {
    if (!kickWorker) return;
    const t = now();
    if (!force && t - lastKick < KICK_INTERVAL_MS) return;
    try {
      // A call with nothing to run leaves the throttle alone: a real job queued a moment later must not wait.
      if (kickWorker() !== false) lastKick = t;
    } catch (error) {
      lastKick = t; // a failing start is not retried every check
      onError(error as Error);
    }
  };
  // A restore replaces the file under every connection, including this one: while it runs, no call
  // may write (a write would wait on the restore's lock and freeze this process).
  let replacing: Promise<unknown> | null = null;
  let afterRestore: Change[] = [];
  let lastId = 0; // set below, once the changes can be read
  const replacingDatabase: Context["replacingDatabase"] = (run) => {
    const done = run();
    // Calls wait on this, which also does the clean-up, so none can start before it is done.
    replacing = done
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        replacing = null;
        // The restored change_log may end below where this host had read to: start again from its end.
        lastId = latestChangeId(store.db);
        afterRestore = ALL_TABLES.map((tbl) => ({ tbl, rowId: "*", op: "update" }));
      });
    return done;
  };
  const connector = createConnectRunner({
    ...connectRunner,
    store,
    target: connect,
    onChange: (run) => onConnectRun?.(run),
    desktopRunning:
      connectRunner?.desktopRunning ??
      (desktopProcess ? () => claudeDesktopRunning(desktopProcess, connect?.env) : undefined),
  });
  // After a download the model loads at once (G-7), where the host warms it at all (the app's host).
  const warm = (dataDir: string) => {
    if (warmUpDelayMs === undefined) return;
    warmUp(dataDir).catch((error: unknown) =>
      onError(error instanceof Error ? error : new Error(String(error))),
    );
  };
  const sharing = createSkillSharing(store.dataDir, skills?.env ?? process.env);
  const ctx: Context = {
    sharing,
    store,
    skillsEnv: skills?.env ?? process.env,
    kick,
    connect,
    replacingDatabase,
    restoring: () => replacing !== null,
    projectsDir,
    download,
    warm,
    connector,
    desktopProcess,
  };

  // Jobs are also queued by other processes, so look now and then, not only after our own writes.
  if (kickCheckMs !== undefined) {
    setInterval(() => kick(), kickCheckMs).unref();
    const checkChildren = () => {
      if (replacing || !store.db.open || store.readOnly) return;
      try {
        if (queueClaudeChildren(store, projectsDir) > 0) kick();
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const checkDelegations = () => {
      if (replacing || !store.db.open || store.readOnly) return;
      try {
        if (syncDelegations(store) > 0) kick();
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const checkFiles = () => {
      if (replacing || !store.db.open || store.readOnly) return;
      try {
        if (queueFileChecks(store)) kick();
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    };
    setTimeout(checkFiles, kickCheckMs).unref();
    setInterval(checkFiles, FILE_CHECK_EVERY_MS).unref();
    setTimeout(checkDelegations, kickCheckMs).unref();
    setInterval(checkDelegations, 30_000).unref();
    setTimeout(checkChildren, kickCheckMs).unref();
    setInterval(checkChildren, SWEEP_EVERY_MS).unref();
  }

  // config.json may have been changed by hand while the app was closed.
  // A failure (a locked database) must not stop the host: ask() checks the file before it sends.
  try {
    if (!store.readOnly && syncUpkeep(store)) kick({ force: true });
  } catch (error) {
    onError(error instanceof Error ? error : new Error(String(error)));
  }

  // The model loads in this process so search can use it; until it is ready, search is keyword-only.
  if (warmUpDelayMs !== undefined) {
    setTimeout(() => {
      warmUp(store.dataDir).catch((error: unknown) =>
        onError(error instanceof Error ? error : new Error(String(error))),
      );
    }, warmUpDelayMs).unref();
  }

  // The search model installs itself: no button to press, and a missing or damaged one comes back.
  let stopModels = () => {};
  if (models) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const later = (ms: number) => {
      if (stopped) return;
      timer = setTimeout(() => void install(), ms);
      timer.unref();
    };
    const install = async () => {
      if (replacing) return later(models.retryMs);
      try {
        await installSearchModel(ctx);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendLog(store.dataDir, "network.log", `automatic model install will retry: ${message}`);
        later(models.retryMs);
      }
    };
    later(models.delayMs);
    stopModels = () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  if (backups) {
    let backingUp = false;
    const backup = () => {
      // A running worker checks the daily backup itself (G-4): don't make a second one beside it.
      // Nor start another while this one is still being written: the newest backup does not exist
      // until it is finished, so a second check would find none due and make a duplicate.
      if (replacing || backingUp) return;
      backingUp = true;
      Promise.resolve()
        .then(() => (workerAlive(store.db) ? null : backupIfDue(store)))
        .catch((error: unknown) =>
          onError(error instanceof Error ? error : new Error(String(error))),
        )
        .finally(() => {
          backingUp = false;
        });
    };
    setTimeout(() => {
      backup();
      setInterval(backup, backups.checkMs).unref();
    }, backups.delayMs).unref();
  }

  // Documents are real files: fold in what an outside editor changed, when the folder says so
  // and once at the start. What it writes reaches the renderer as changes, like any write.
  let stopWatching = () => {};
  if (docs) {
    const reindex = (run: () => { adopted: number; updated: number }) => {
      if (replacing) return;
      try {
        const { adopted, updated } = run();
        if (adopted + updated > 0) kick(); // the new text needs its meaning-vectors
      } catch (error) {
        onError(error as Error);
      }
    };
    stopWatching = watchDocs(store.dataDir, {
      debounceMs: docs.debounceMs ?? DOC_WATCH_DEBOUNCE_MS,
      onError,
      onChange: (slug) =>
        reindex(() => (slug === null ? reindexDocs(store) : reindexDocsBySlug(store, slug))),
    });
    setTimeout(() => reindex(() => reindexDocs(store)), docs.scanDelayMs).unref();
  }

  // The skill library: agents' folders are real files too. A sync at the start, a watcher per
  // folder, and a stat-only rescan now and then in case a watcher missed something.
  let stopSkills = () => {};
  if (skills) {
    const env = skills.env ?? process.env;
    let closed = false;
    let sources: SkillSource[] = [];
    const list = (): SkillSource[] => {
      sources = listSkillSources(store.db, env);
      return sources;
    };
    // Only a sync that queued jobs wakes the worker: an unchanged rescan starts nothing.
    const queued = (report: { jobsQueued: number }) => {
      if (report.jobsQueued > 0) kick();
    };
    const guarded = (run: () => Promise<void>) => {
      if (closed || replacing) return;
      run().catch((error: unknown) =>
        onError(error instanceof Error ? error : new Error(String(error))),
      );
    };
    const clock = skills.now ? { now: skills.now } : {};
    let fullRunning = false;
    let refreshAfterCopy = false;
    const syncAll = (startup: boolean) =>
      guarded(async () => {
        if (fullRunning) return;
        fullRunning = true;
        try {
          const report = await syncSkills(store, { env, startup, sources: list(), ...clock });
          if (closed) return;
          watcher.refresh(); // plugins installed or projects linked since the last look
          queued(report);
        } finally {
          fullRunning = false;
          if (refreshAfterCopy) {
            refreshAfterCopy = false;
            syncAll(false);
          }
        }
      });
    // One pending timer per key, never stacked: a scan that is already waiting will see the latest state.
    const pending = new Map<string, ReturnType<typeof setTimeout>>();
    const later = (key: string, ms: number, run: () => void) => {
      if (closed || pending.has(key)) return;
      const timer = setTimeout(() => {
        pending.delete(key);
        run();
      }, ms);
      timer.unref();
      pending.set(key, timer);
    };
    /** Scans one source; `chase`: also follow up what it left behind (a watch event's scans, not the follow-up itself). */
    const scanSource = (id: string, fallback: SkillSource | undefined, chase: boolean) =>
      guarded(async () => {
        // The latest listing's version of it (a plugin's skill list may have changed since).
        const current = sources.find((s) => s.id === id) ?? fallback;
        if (!current) return;
        const report: SourceSyncReport = await syncSkillSource(store, current, { env, ...clock });
        if (closed) return;
        queued(report);
        if (chase && hasCandidate(store.db, id))
          later(`follow\0${id}`, skills.followUpMs ?? SKILL_FOLLOW_UP_MS, () =>
            scanSource(id, current, false),
          );
      });
    const watcher = watchSkills({
      sources: () => (sources.length > 0 ? sources : list()),
      discovery: () => pluginWatchTargets(env),
      debounceMs: skills.debounceMs ?? SKILL_WATCH_DEBOUNCE_MS,
      onError,
      onSource: (source) => {
        scanSource(source.id, source, true);
        if (source.scope === "user") later("share", 100, autoShare);
        // fs.watch gets nothing for a change inside a linked sub-folder, so the sources whose
        // installs live under this root are scanned too.
        const delay = Math.min(skills.debounceMs ?? SKILL_WATCH_DEBOUNCE_MS, 500);
        for (const other of sourcesLinkedInto(store.db, source.root, source.id))
          later(`link\0${other}`, delay, () => scanSource(other, undefined, true));
      },
      onDiscover: () => syncAll(false),
    });
    ctx.refreshSkillWatch = watcher.refresh;
    const autoShare = () =>
      guarded(async () => {
        const result = await sharing.auto();
        if (!result || closed) return;
        watcher.refresh();
        if (result.mode !== "automatic" || !result.copied) return;
        // Newly created agent roots have no watcher yet. A scan already in progress
        // may have passed those folders, so queue one more scan in that case.
        if (fullRunning) refreshAfterCopy = true;
        else syncAll(false);
      });
    const shareTimer = setInterval(autoShare, 30000);
    shareTimer.unref();
    const first = setTimeout(() => {
      autoShare();
      syncAll(true);
    }, skills.scanDelayMs);
    const every = setInterval(() => syncAll(false), skills.everyMs ?? SKILL_SCAN_EVERY_MS);
    first.unref();
    every.unref();
    stopSkills = () => {
      closed = true;
      clearInterval(shareTimer);
      clearTimeout(first);
      clearInterval(every);
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      watcher();
    };
  }

  // Start from now: the renderer loads current state itself, then follows changes.
  lastId = latestChangeId(store.db);

  return {
    close() {
      sharing.stop();
      stopModels();
      stopWatching();
      stopSkills();
    },
    async handle(request) {
      const id = typeof request?.id === "number" ? request.id : -1;
      try {
        const { method, params } = request;
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method: ${String(method)}`);
        // See replacingDatabase. Asking whether a restore runs must not wait for it to end.
        if (method !== "restoreRunning") while (replacing) await replacing;
        const fn = methods[method] as (ctx: Context, p: unknown) => unknown;
        return { id, ok: true, result: await fn(ctx, params ?? {}) };
      } catch (error) {
        if (error instanceof ZodError) {
          // A bad request is a bug in the window: one sentence, never the raw issue list (G-28).
          return { id, ok: false, code: "invalid", error: zodSentence(error) };
        }
        // Anything that isn't a KeplerError goes to the log as it is, and to the window as a code
        // and one sentence (A-I3).
        const raw = error instanceof KeplerError ? error.cause : error;
        if (raw !== undefined && !(raw instanceof KeplerError))
          onError(raw instanceof Error ? raw : new Error(String(raw)));
        const plain = plainError(error);
        const response: HostResponse = { id, ok: false, error: plain.message, code: plain.code };
        if (plain.details !== undefined) response.details = plain.details;
        return response;
      }
    },
    pollChanges() {
      try {
        const next = changesAfter(store.db, lastId);
        lastId = next.lastId;
        const restored = afterRestore;
        afterRestore = [];
        return [...restored, ...next.changes];
      } catch (error) {
        onError(error as Error);
        return [];
      }
    },
    pruneChanges() {
      if (replacing) return 0;
      try {
        return pruneChangeLog(store);
      } catch (error) {
        onError(error as Error);
        return 0;
      }
    },
  };
}
