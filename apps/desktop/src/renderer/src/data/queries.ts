// What the screens read: TanStack Query hooks over the back-end host, kept current by the
// changes the host pushes (any process can write) and by polling for background work.
import type {
  Change,
  Counts,
  JobStatus,
  ListMemoryRowsInput,
  ListSessionRowsInput,
  SearchParams,
} from "@kepler/backend/protocol";
import {
  keepPreviousData,
  QueryClient,
  type QueryKey,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { rpc } from "../host";
import type { RpcClient } from "../rpc";

export const SEARCH_DEBOUNCE_MS = 120;
/** Changes pushed within this long of the first are refetched together. */
export const LIVE_UPDATE_WINDOW_MS = 250;
export const JOB_STATUS_POLL_MS = 5_000;
export const useReviewCounts = () =>
  useQuery({
    queryKey: ["conflicts", "counts"],
    queryFn: () => rpc.call("reviewCounts", {}),
    refetchInterval: JOB_STATUS_POLL_MS,
  });

/**
 * Every query key, so the hooks and `invalidateFor` agree. Prefix matching does the grouping:
 * `["memory"]` is every memory, `["session", id]` is one session on any page.
 */
export const keys = {
  memories: (filter: ListMemoryRowsInput) => ["memories", filter] as const,
  home: (since: string) => ["home", since] as const,
  memory: (id: string) => ["memory", id] as const,
  memoryHistory: (id: string) => ["memoryHistory", id] as const,
  memoryTrace: (id: string) => ["memoryTrace", id] as const,
  projects: (includeArchived: boolean) => ["projects", includeArchived] as const,
  project: (id: string) => ["project", id] as const,
  docs: (project: string) => ["docs", project] as const,
  doc: (project: string, path: string, version?: number) =>
    ["doc", project, path, version ?? null] as const,
  docHistory: (project: string, path: string) => ["docHistory", project, path] as const,
  sessions: (filter: ListSessionRowsInput) => ["sessions", filter] as const,
  session: (id: string, page?: number) => ["session", id, page ?? null] as const,
  jobStatus: () => ["jobStatus"] as const,
  counts: () => ["counts"] as const,
  importStatus: () => ["importStatus"] as const,
  ignoredPaths: () => ["ignoredPaths"] as const,
  backups: () => ["backups"] as const,
  backupSettings: () => ["backupSettings"] as const,
  topicSettings: () => ["topicSettings"] as const,
  outbound: (limit: number) => ["outbound", limit] as const,
  aiSettings: () => ["ai"] as const,
  lastSort: () => ["lastSort"] as const,
  summaryCoverage: () => ["summaryCoverage"] as const,
  claudeStatus: () => ["claudeStatus"] as const,
  modelStatus: () => ["modelStatus"] as const,
  modelDownloadProgress: () => ["modelDownloadProgress"] as const,
  desktopInstructions: () => ["desktopInstructions"] as const,
  search: (query: string, options: SearchOptions) => ["search", query, options] as const,
  spaceScene: () => ["spaceScene"] as const,
  skills: () => ["skills"] as const,
  skill: (id: string) => ["skill", id] as const,
  skillStats: () => ["skillStats"] as const,
  skillSearch: (query: string, includeArchived: boolean) =>
    ["skillSearch", query, includeArchived] as const,
};

type SearchOptions = Omit<SearchParams, "query">;

/** Answers stay until a change says otherwise: nothing refetches on its own except job status. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
}

// ---- Live updates ----

/**
 * Which queries a change_log table can affect. `byId` families are keyed by the changed row's
 * id; `always` families are refetched for any row. Some tables log less than they touch: a link
 * names only its `from` memory, a document only its own id.
 */
const AFFECTED: Record<string, { byId: string[]; always: string[] }> = {
  // A memory's trace (memoryTrace) shows what it cites as it is now: a handoff's revision, a
  // document's version, a skill's text, another memory's version, a session's title and skills, and
  // a commit as the project's folders have it. So changes to those tables refresh every trace, not
  // only the changed row's own; nothing else does (a project's own row is not in a trace).
  handoff: { always: ["handoffs", "memoryTrace"], byId: [] },
  // A memory is also shown inside projects (count, pinned), session detail and search results.
  memory: {
    byId: ["memory", "memoryHistory"],
    always: [
      "memories",
      "home",
      "counts",
      "projects",
      "project",
      "session",
      "search",
      "spaceScene",
      "memoryTrace",
    ],
  },
  // A memory's panel names its session and project, so their changes refresh the memories too.
  session: {
    byId: ["session"],
    always: [
      "sessions",
      "counts",
      "search",
      "importStatus",
      "summaryCoverage",
      "memory",
      "memoryTrace",
    ],
  },
  project: {
    byId: ["project"],
    always: ["projects", "home", "counts", "spaceScene", "memory", "search"],
  },
  project_path: { byId: ["project"], always: ["projects", "memoryTrace"] },
  document: {
    byId: [],
    always: ["project", "search", "docs", "doc", "docHistory", "memoryTrace"],
  },
  // Links between projects draw arcs in the space.
  topic: { byId: [], always: ["spaceScene", "memories", "search"] },
  link: { byId: [], always: ["memory", "home", "spaceScene", "memoryTrace"] },
  // A skill's text, category or state, and where it is installed (agents, removal).
  skill: { byId: ["skill"], always: ["skills", "skillStats", "skillSearch", "memoryTrace"] },
  skill_install: { byId: ["skill"], always: ["skills", "skillStats", "skillSearch"] },
};

/** The query keys to invalidate for these changes, each once. `rowId: "*"` means every row of the table. */
export function queryKeysFor(changes: Change[]): QueryKey[] {
  const found = new Map<string, QueryKey>();
  const add = (key: QueryKey) => found.set(JSON.stringify(key), key);
  for (const { tbl, rowId } of changes) {
    if (
      [
        "memory",
        "link",
        "topic",
        "impact_dismissal",
        "document",
        "project",
        "handoff",
        "session",
        "skill",
        "skill_install",
      ].includes(tbl)
    )
      add(["knowledge"]);
    const affected = AFFECTED[tbl];
    if (!affected) continue;
    for (const family of affected.byId) add(rowId === "*" ? [family] : [family, rowId]);
    for (const family of affected.always) add([family]);
  }
  return [...found.values()];
}

/** Marks what the changes touched as stale; what is on screen is fetched again. */
export async function invalidateFor(client: QueryClient, changes: Change[]): Promise<void> {
  await Promise.all(
    queryKeysFor(changes).map((queryKey) => client.invalidateQueries({ queryKey })),
  );
}

/** Holds on live updates per client: while any is held, changes wait and refresh once at the end. */
const holds = new WeakMap<QueryClient, { count: number; waiting: (() => void)[] }>();

/**
 * Holds the refresh that changes cause until the returned function is called: a bulk of a
 * thousand writes refetches the list once, at its end, not every 250 ms meanwhile (UI-20).
 */
export function holdLiveUpdates(client: QueryClient): () => void {
  let hold = holds.get(client);
  if (!hold) {
    hold = { count: 0, waiting: [] };
    holds.set(client, hold);
  }
  const held = hold;
  held.count += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.count -= 1;
    if (held.count === 0) for (const flush of held.waiting.splice(0)) flush();
  };
}

/**
 * Wires the host to the cache. Changes refresh what they touch, gathered over a short window: a
 * burst of writes (an import, the summarizer) refetches each query once. The window starts at the
 * first change, so a steady stream still refreshes every LIVE_UPDATE_WINDOW_MS. A new port means
 * the back end restarted and changes made meanwhile were never pushed, so everything on screen is
 * fetched again. Returns a function that undoes the wiring.
 */
export function connectLiveUpdates(
  source: Pick<RpcClient, "onChanges" | "onReconnect">,
  client: QueryClient,
): () => void {
  let pending: Change[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = [];
  };
  const flush = () => {
    const batch = pending;
    cancel();
    if (batch.length > 0) void invalidateFor(client, batch);
  };
  const stopChanges = source.onChanges((changes) => {
    pending.push(...changes);
    timer ??= setTimeout(() => {
      // A bulk is running: what it changed is refreshed once, when it ends.
      const hold = holds.get(client);
      if (hold && hold.count > 0) hold.waiting.push(flush);
      else flush();
    }, LIVE_UPDATE_WINDOW_MS);
  });
  const stopReconnect = source.onReconnect(() => {
    cancel(); // everything is fetched again anyway
    void client.invalidateQueries();
  });
  return () => {
    cancel();
    stopChanges();
    stopReconnect();
  };
}

// ---- Memories ----

/**
 * Every memory for the List sheet (active ones, or with `archived: true` archived ones), newest
 * change first, each with a snippet and no body: the sheet sorts and filters them itself. The
 * full memory comes from `useMemory`.
 */
export function useMemories(filter: ListMemoryRowsInput = {}) {
  return useQuery({
    queryKey: keys.memories(filter),
    queryFn: () => rpc.call("listMemoryRows", filter),
  });
}

/** Home's newest notes, and every note since a day to count: a bounded read, unlike useMemories. */
export function useHomeFeed(since: string) {
  return useQuery({
    queryKey: keys.home(since),
    queryFn: () => rpc.call("homeFeed", { since }),
    placeholderData: keepPreviousData,
  });
}

/** One memory with its project, session and links. Nothing is fetched for a null id. */
export function useMemory(id: string | null) {
  return useQuery({
    queryKey: keys.memory(id ?? ""),
    queryFn: () => rpc.call("getMemory", { id: id ?? "" }),
    enabled: id !== null,
  });
}

export function useMemoryHistory(id: string | null) {
  return useQuery({
    queryKey: keys.memoryHistory(id ?? ""),
    queryFn: () => rpc.call("memoryHistory", { id: id ?? "" }),
    enabled: id !== null,
  });
}

/**
 * How a memory came to be: its evolutions, its references with their state when recorded and
 * now, and the sessions that wrote it. Nothing is fetched for a null id.
 */
export function useMemoryTrace(id: string | null) {
  return useQuery({
    queryKey: keys.memoryTrace(id ?? ""),
    queryFn: () => rpc.call("memoryTrace", { id: id ?? "" }),
    enabled: id !== null,
  });
}

/**
 * Once per opening of a memory that cites pull requests: the host checks them again under the
 * user's GitHub policy, then the trace is read again. The check writes only the shared PR cache,
 * so no change is pushed for it. A failure leaves the states as they were ("Not checked yet").
 */
export function useRefreshReferences(id: string) {
  const trace = useMemoryTrace(id);
  const client = useQueryClient();
  const asked = useRef(false);
  const citesPulls = trace.data?.references?.some((r) => r.type === "pr") === true;
  useEffect(() => {
    if (!citesPulls || asked.current) return;
    asked.current = true;
    rpc.call("refreshReferences", { id }).then(
      () => client.invalidateQueries({ queryKey: keys.memoryTrace(id) }),
      // The states stay as they were; the reason (a GitHub policy, the network) goes to the log.
      (err: unknown) => console.warn("[references] Couldn't refresh the PR states:", err),
    );
  }, [citesPulls, id, client]);
}

// ---- The space ----

/**
 * Everything the space draws: the sun, planets, moons and arcs, placed. Kept current by the change
 * log (memories, projects and links).
 */
export function useSpaceScene() {
  return useQuery({ queryKey: keys.spaceScene(), queryFn: () => rpc.call("spaceScene", {}) });
}

// ---- Projects ----

export function useProjects(includeArchived = false) {
  return useQuery({
    queryKey: keys.projects(includeArchived),
    queryFn: () => rpc.call("listProjects", { include_archived: includeArchived }),
  });
}

/** A project's overview: paths, pinned memories and documents. */
export function useProject(id: string | null) {
  return useQuery({
    queryKey: keys.project(id ?? ""),
    queryFn: () => rpc.call("getProject", { project: id ?? "" }),
    enabled: id !== null,
  });
}

/**
 * Refetches the projects on screen now. The host's change push does it within a fraction of a
 * second; the Projects sheet calls this after its own writes so a click shows at once.
 */
export function useRefreshProjects(): () => void {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: ["project"] });
    void client.invalidateQueries({ queryKey: ["projects"] });
  };
}

// ---- Documents ----

/** Every document of a project, recycled ones included. The host folds in outside edits first. */
export function useDocs(project: string) {
  return useQuery({
    queryKey: keys.docs(project),
    queryFn: () => rpc.call("listDocs", { project }),
  });
}

/** A document's current text, or with `version` an earlier one. Nothing is fetched for a null path. */
export function useDoc(project: string, path: string | null, version?: number) {
  return useQuery({
    queryKey: keys.doc(project, path ?? "", version),
    queryFn: () => rpc.call("readDoc", { project, path: path ?? "", version }),
    enabled: path !== null,
  });
}

export function useDocHistory(project: string, path: string | null) {
  return useQuery({
    queryKey: keys.docHistory(project, path ?? ""),
    queryFn: () => rpc.call("docHistory", { project, path: path ?? "" }),
    enabled: path !== null,
  });
}

// ---- Sessions ----

/** Sessions for the timeline, newest first: by default every active one, each with its summaryState. */
export function useSessions(filter: ListSessionRowsInput = {}) {
  return useQuery({
    queryKey: keys.sessions(filter),
    queryFn: () => rpc.call("listSessionRows", filter),
  });
}

/** A session with its summary. With a `page`, also that page of the transcript (from 1). */
export function useSession(id: string | null, page?: number) {
  return useQuery({
    queryKey: keys.session(id ?? "", page),
    queryFn: () => rpc.call("getSession", { id: id ?? "", page, include_briefings: true }),
    enabled: id !== null,
  });
}

/**
 * The first `count` pages of a session's transcript, one query each (page 1 is the one `useSession(id, 1)`
 * already holds). Pages are asked for in order, a page at a time, as the reader scrolls.
 */
export function useSessionPages(id: string, count: number) {
  return useQueries({
    queries: Array.from({ length: count }, (_, i) => ({
      queryKey: keys.session(id, i + 1),
      queryFn: () => rpc.call("getSession", { id, page: i + 1 }),
    })),
  });
}

// ---- Background work ----

const COUNTS: (keyof JobStatus)[] = ["waiting", "running", "failed", "waitingForClaude", "paused"];
const countsOf = (status: JobStatus) => COUNTS.map((name) => status[name]).join();

/**
 * The change log has no job rows, so background work is polled. When the counts move a summary
 * may have started, finished or failed, and the sessions' `summaryState` is fetched again.
 * (The summary landing is also a session row change and arrives as a change.)
 */
async function fetchJobStatus(client: QueryClient): Promise<JobStatus> {
  const before = client.getQueryData<JobStatus>(keys.jobStatus());
  const status = await rpc.call("jobStatus", {});
  if (before && countsOf(before) !== countsOf(status)) {
    void client.invalidateQueries({ queryKey: ["sessions"] });
    void client.invalidateQueries({ queryKey: ["session"] });
    // A summary run or a sweep also wrote to the network log and the import counts.
    void client.invalidateQueries({ queryKey: ["outbound"] });
    void client.invalidateQueries({ queryKey: ["importStatus"] });
    void client.invalidateQueries({ queryKey: ["summaryCoverage"] });
  }
  return status;
}

/** Polls every 5 seconds, and only while the window is showing. */
export function useJobStatus() {
  const client = useQueryClient();
  return useQuery({
    queryKey: keys.jobStatus(),
    queryFn: () => fetchJobStatus(client),
    refetchInterval: JOB_STATUS_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

// ---- Search ----

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Keyword and meaning search across everything. Asks 120 ms after the last keystroke, and not
 * at all for an empty box. While the next answer loads, the previous one stays
 * (`isPlaceholderData`), so the palette doesn't flicker. `stale`: what `data` holds answers an
 * earlier query (the box changed since, or the answer for it hasn't come): show it as such, and
 * never open it with Enter (UI-12).
 */
export function useSearch(query: string, options: SearchOptions = {}) {
  const typed = query.trim();
  const text = useDebounced(typed, SEARCH_DEBOUNCE_MS);
  const result = useQuery({
    queryKey: keys.search(text, options),
    queryFn: () => rpc.call("search", { query: text, ...options }),
    enabled: text !== "",
    placeholderData: text === "" ? undefined : keepPreviousData,
  });
  const stale = typed !== "" && (typed !== text || result.isPlaceholderData);
  return { ...result, stale };
}

// ---- Skills ----

/** The skill list asks in pages of this many (the host's cap). */
const SKILL_PAGE = 200;

/**
 * Every skill Kepler knows, removed and archived ones included, so the places' counts and the
 * list come from one answer. A few hundred at most; read page by page.
 */
export function useSkills() {
  return useQuery({
    queryKey: keys.skills(),
    queryFn: async () => {
      const all = [];
      let offset = 0;
      for (;;) {
        const page = await rpc.call("listSkills", {
          include_removed: true,
          include_archived: true,
          limit: SKILL_PAGE,
          offset,
        });
        all.push(...page.skills);
        if (page.nextOffset === null) return all;
        offset = page.nextOffset;
      }
    },
  });
}

/** One skill with its text, installs and every version's text (for History's comparison). */
export function useSkill(id: string | null) {
  return useQuery({
    queryKey: keys.skill(id ?? ""),
    queryFn: () => rpc.call("getSkill", { skill: id ?? "", include_version_bodies: true }),
    enabled: id !== null,
  });
}

/** How many skills are installed, for the rail. */
export function useSkillStats() {
  return useQuery({ queryKey: keys.skillStats(), queryFn: () => rpc.call("skillStats", {}) });
}

/** Keyword and meaning search over skills, 120 ms after the last keystroke. */
export function useSkillSearch(query: string, includeArchived: boolean) {
  const typed = query.trim();
  const text = useDebounced(typed, SEARCH_DEBOUNCE_MS);
  const result = useQuery({
    queryKey: keys.skillSearch(text, includeArchived),
    queryFn: () =>
      rpc.call("searchSkills", {
        query: text,
        include_removed: true,
        include_archived: includeArchived,
        limit: 50,
      }),
    enabled: text !== "",
    placeholderData: text === "" ? undefined : keepPreviousData,
  });
  const stale = typed !== "" && (typed !== text || result.isPlaceholderData);
  return { ...result, stale };
}

// ---- The rail's counts ----

/**
 * How many active memories, sessions and projects there are, for the rail: one cheap count call,
 * so no list is loaded while its sheet is closed. Undefined until loaded.
 */
export function useDockCounts(): Partial<Counts> {
  return useQuery({ queryKey: keys.counts(), queryFn: () => rpc.call("countAll", {}) }).data ?? {};
}

// ---- Settings ----
// What the Settings sheet reads. Most of it is not in the change log (config.json, the backups
// folder, the network log), and other processes write it (the worker, the daily backup, Claude
// through MCP): so it is fetched again each time Settings opens (SETTINGS_FRESH), and each Settings
// write refetches its own queries (useRefreshSettings).

/** Settings reads are never taken from the cache when the sheet opens. */
const SETTINGS_FRESH = { staleTime: 0 } as const;

/** When the last sweep ran, how many sessions are imported and summarized, and the backlog. */
export function useImportStatus() {
  return useQuery({
    queryKey: keys.importStatus(),
    queryFn: () => rpc.call("importStatus", {}),
    ...SETTINGS_FRESH,
  });
}

export function useIgnoredPaths() {
  return useQuery({
    queryKey: keys.ignoredPaths(),
    queryFn: () => rpc.call("listIgnoredPaths", {}),
    ...SETTINGS_FRESH,
  });
}

/** The backups, newest first. */
export function useBackups() {
  return useQuery({
    queryKey: keys.backups(),
    queryFn: () => rpc.call("listBackups", {}),
    ...SETTINGS_FRESH,
  });
}

export function useBackupSettings() {
  return useQuery({
    queryKey: keys.backupSettings(),
    queryFn: () => rpc.call("getBackupSettings", {}),
    ...SETTINGS_FRESH,
  });
}

/** Whether agents may name topics (Settings → Agents). */
export function useTopicSettings() {
  return useQuery({
    queryKey: keys.topicSettings(),
    queryFn: () => rpc.call("getTopicSettings", {}),
    ...SETTINGS_FRESH,
  });
}

/** The last `limit` outbound calls from the network log, newest first. */
export function useOutboundLog(limit: number) {
  return useQuery({
    queryKey: keys.outbound(limit),
    queryFn: () => rpc.call("outboundLog", { limit }),
    ...SETTINGS_FRESH,
  });
}

/**
 * The one AI provider and model, its key state, AI upkeep and whether it can be used now. The
 * worker changes the waiting counts and the not-ready mark, so it is polled while shown.
 */
export function useAiSettings() {
  return useQuery({
    queryKey: keys.aiSettings(),
    queryFn: () => rpc.call("aiSettings", {}),
    refetchInterval: JOB_STATUS_POLL_MS,
    ...SETTINGS_FRESH,
  });
}

/** The newest batch the AI filed that can still be undone. */
export function useLastSort() {
  return useQuery({
    queryKey: keys.lastSort(),
    queryFn: () => rpc.call("lastSort", {}),
    refetchInterval: JOB_STATUS_POLL_MS,
    ...SETTINGS_FRESH,
  });
}

/** How many finished sessions have a summary, and why the others don't. */
export function useSummaryCoverage() {
  return useQuery({
    queryKey: keys.summaryCoverage(),
    queryFn: () => rpc.call("summaryCoverage", {}),
    ...SETTINGS_FRESH,
  });
}

/** Whether `claude` is found and signed in. Asked each time it is shown: the person may have just signed in. */
export function useClaudeStatus() {
  return useQuery({
    queryKey: keys.claudeStatus(),
    queryFn: () => rpc.call("claudeStatus", {}),
    ...SETTINGS_FRESH,
  });
}

/** Whether the search model is on disk and whole: "ok", "missing" or "corrupt". */
export function useModelStatus() {
  return useQuery({
    queryKey: keys.modelStatus(),
    queryFn: () => rpc.call("modelStatus", {}),
    ...SETTINGS_FRESH,
  });
}

/**
 * How far the host's model download is. Asked every half second while one runs, so a page opened
 * again mid-download shows it (G-18), and once on opening otherwise.
 */
export function useModelDownloadProgress(watch: boolean) {
  return useQuery({
    queryKey: keys.modelDownloadProgress(),
    queryFn: () => rpc.call("modelDownloadProgress", {}),
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (query) => (watch || query.state.data?.running ? 500 : false),
  });
}

/** The paragraph for Claude Desktop's personal preferences. */
export function useDesktopInstructions() {
  return useQuery({
    queryKey: keys.desktopInstructions(),
    queryFn: () => rpc.call("desktopInstructions", {}),
  });
}

type SettingsQuery =
  | "jobStatus"
  | "importStatus"
  | "ignoredPaths"
  | "backups"
  | "backupSettings"
  | "topicSettings"
  | "outbound"
  | "summaryCoverage"
  | "claudeStatus"
  | "modelStatus"
  | "modelDownloadProgress";

/** Refetches the named Settings queries now, after a write the change log doesn't report. */
export function useRefreshSettings(): (...names: SettingsQuery[]) => void {
  const client = useQueryClient();
  return (...names) => {
    for (const name of names) void client.invalidateQueries({ queryKey: [name] });
  };
}
