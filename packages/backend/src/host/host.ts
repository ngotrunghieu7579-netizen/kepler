// The core of the app's back-end host: answers RPC calls and reports changes.
// No Electron here; host/index.ts wires it to Electron's utilityProcess.
// Nothing here throws: a host that dies leaves the window blank, so errors become
// error responses or go to onError, and the next poll tries again.
import { DESKTOP_PREFERENCES_TEXT } from "../briefing/guidance.js";
import { changesAfter, latestChangeId, pruneChangeLog } from "../db/change-log.js";
import type { Store } from "../db/open.js";
import { DOC_WATCH_DEBOUNCE_MS, watchDocs } from "../docs/watch.js";
import { downloadModel, removeModelFiles, verifyModel, warmEmbedder } from "../embed/model.js";
import { KeplerError } from "../errors.js";
import {
  detailWithSummaryState,
  withGists,
  withSummaryState,
  withSummaryStates,
} from "../jobs/summary-state.js";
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
import { searchMemory } from "../ops/search.js";
import {
  archiveSession,
  getSession,
  listSessionRows,
  listSessions,
  restoreSession,
  updateSession,
} from "../ops/sessions.js";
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
  connectInput,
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
import { memoryNeighbours, spaceScene } from "../ops-app-only/space.js";
import { setSummaryModel, summaryModel } from "../ops-app-only/summarizer.js";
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
  downloadModel?: (dataDir: string) => Promise<void>;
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

/** Model downloads in progress, by data folder. */
const downloads = new Map<string, Promise<void>>();

/** The background worker is kicked at most this often. */
const KICK_INTERVAL_MS = 30_000;

/** The app host looks for runnable jobs this often. */
export const KICK_CHECK_MS = 2_000;

/** The app host warms the embedding model this long after it starts. */
export const WARM_UP_DELAY_MS = 5_000;

/** The app host re-indexes every project's documents this long after it starts. */
export const DOC_SCAN_DELAY_MS = 3_000;

/** The automatic backup is checked this long after the host starts, then every hour. */
export const BACKUP_DELAY_MS = 20_000;
export const BACKUP_CHECK_MS = 60 * 60 * 1000;

/** What `changes` reports after a restore: every table, no single row. */
const ALL_TABLES = ["memory", "project", "project_path", "session", "document", "link"];

interface Context {
  store: Store;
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
  /** Downloads the search model into a data folder. */
  download: (dataDir: string) => Promise<void>;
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
  restoreMemoryVersion: queuesJobs(({ store }, p) => restoreMemoryVersion(store, CALLER, p)),
  linkMemories: ({ store }, p) => linkMemories(store, CALLER, p),
  unlinkMemories: ({ store }, p) => unlinkMemories(store, CALLER, p),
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
  getSummaryModel: ({ store }) => summaryModel(store),
  setSummaryModel: ({ store }, p) => setSummaryModel(store, p),

  // Connecting Claude
  planConnection: ({ store, connect }, p) => {
    if (!connect) {
      throw new KeplerError(
        "invalid",
        "Connecting needs Node.js, which was not found. Install it, or run `kepler connect` from a terminal.",
      );
    }
    return planConnection({ ...connectInput.parse(p), ...connect, dataDir: store.dataDir });
  },
  applyConnection: ({ store }, p) =>
    applyConnection(applyConnectionInput.parse(p).token, { store }),
  desktopInstructions: () => DESKTOP_PREFERENCES_TEXT,

  // Backups, export and the search model
  backupNow: ({ store }) => backupNow(store),
  listBackups: ({ store }) => listBackups(store.dataDir),
  restoreBackup: (ctx, p) => ctx.replacingDatabase(() => restoreBackup(ctx.store, p)),
  exportEverything: ({ store }, p) => exportEverything(store, p),
  modelStatus: ({ store }) => verifyModel(store.dataDir),
  downloadModel: async ({ store, kick, download }) => {
    const dataDir = store.dataDir;
    if (verifyModel(dataDir) === "ok") return "ok";
    // One download at a time per data folder; a second click waits for the first.
    let running = downloads.get(dataDir);
    if (!running) {
      running = (async () => {
        // A damaged copy goes first, only its own folder.
        if (verifyModel(dataDir) === "corrupt") removeModelFiles(dataDir);
        try {
          await download(dataDir);
        } catch (error) {
          // A cut-off download leaves files with no manifest, which would pass as whole: remove them.
          removeModelFiles(dataDir);
          throw error;
        }
      })().finally(() => downloads.delete(dataDir));
      downloads.set(dataDir, running);
    }
    await running;
    const health = verifyModel(dataDir);
    if (health !== "ok") {
      throw new KeplerError(
        "invalid",
        "The search model downloaded, but its files don't check out. Try again.",
      );
    }
    kick({ force: true }); // the memories waiting for meaning-vectors can run now
    return health;
  },
  getBackupSettings: ({ store }) => backupSettings(store),
  setBackupSettings: ({ store }, p) => setBackupSettings(store, p),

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
  memoryNeighbours: ({ store }, p) => memoryNeighbours(store, p.id),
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
    connect,
    backups,
    projectsDir,
    docs,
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
  const ctx: Context = { store, kick, connect, replacingDatabase, projectsDir, download };

  // Jobs are also queued by other processes, so look now and then, not only after our own writes.
  if (kickCheckMs !== undefined) setInterval(() => kick(), kickCheckMs).unref();

  // The model loads in this process so search can use it; until it is ready, search is keyword-only.
  if (warmUpDelayMs !== undefined) {
    setTimeout(() => {
      warmUp(store.dataDir).catch((error: unknown) =>
        onError(error instanceof Error ? error : new Error(String(error))),
      );
    }, warmUpDelayMs).unref();
  }

  if (backups) {
    const backup = () => {
      if (replacing) return;
      backupIfDue(store).catch((error: unknown) =>
        onError(error instanceof Error ? error : new Error(String(error))),
      );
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

  // Start from now: the renderer loads current state itself, then follows changes.
  lastId = latestChangeId(store.db);

  return {
    close() {
      stopWatching();
    },
    async handle(request) {
      const id = typeof request?.id === "number" ? request.id : -1;
      try {
        const { method, params } = request;
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method: ${String(method)}`);
        while (replacing) await replacing; // see replacingDatabase
        const fn = methods[method] as (ctx: Context, p: unknown) => unknown;
        return { id, ok: true, result: await fn(ctx, params ?? {}) };
      } catch (error) {
        const response: HostResponse = { id, ok: false, error: (error as Error).message };
        if (error instanceof KeplerError) {
          response.code = error.code;
          if (error.details !== undefined) response.details = error.details;
        }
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
