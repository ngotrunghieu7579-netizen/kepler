// What the screens write. Each hook is a TanStack mutation over one host method. The host
// reports every write as a change, which refreshes the queries (see queries.ts), so these
// don't touch the cache. Edits, archives and restores also push their inverse onto the undo
// stack. Deleting forever, merging and unlinking push nothing: there is no clean way back.
import type {
  DocCurrent,
  ForgetMemoryInput,
  HostMethod,
  Memory,
  UpdateMemoryInput,
} from "@kepler/backend/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { rpc } from "../host";
import { type HostParams, type HostResult, RpcError } from "../rpc";
import { useUndo } from "./undo";

/** A save that found the memory changed since the editor opened it. `details.current` is the memory as it is now. */
export type ChangedElsewhereError = RpcError & {
  code: "changed_elsewhere";
  details: { current: Memory };
};

export function isChangedElsewhere(error: unknown): error is ChangedElsewhereError {
  return error instanceof RpcError && error.code === "changed_elsewhere";
}

/** A mutation for any host method, with no undo. The ones below add it. */
export function useHostMutation<M extends HostMethod>(method: M) {
  return useMutation<HostResult<M>, Error, HostParams<M>>({
    mutationFn: (params) => rpc.call(method, params),
  });
}

const quoted = (title: string) => `“${title}”`;

// ---- Documents ----

/** A save that found the document changed since the editor loaded it. `details.current` is null when it is gone. */
export type DocChangedElsewhereError = RpcError & {
  code: "changed_elsewhere";
  details: { current: DocCurrent | null };
};

export function isDocChangedElsewhere(error: unknown): error is DocChangedElsewhereError {
  return error instanceof RpcError && error.code === "changed_elsewhere";
}

/**
 * The host's change push refetches documents within about half a second, but the screen acts on
 * its own writes at once (it selects the document it just made or moved). So each document
 * write refetches the document queries itself, and the mutation settles only when they are in.
 */
function useRefreshDocs(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await Promise.all(
      ["docs", "doc", "docHistory"].map((queryKey) =>
        client.invalidateQueries({ queryKey: [queryKey] }),
      ),
    );
  };
}

/** A mutation for a document method that refetches the document queries once it succeeds. */
function useDocMutation<M extends HostMethod>(method: M) {
  const refresh = useRefreshDocs();
  return useMutation<HostResult<M>, Error, HostParams<M>>({
    mutationFn: (params) => rpc.call(method, params),
    onSuccess: refresh,
  });
}

export const useWriteDoc = () => useDocMutation("writeDoc");
export const useMoveDoc = () => useDocMutation("moveDoc");
export const useRestoreDoc = () => useDocMutation("restoreDoc");
export const useRestoreDocVersion = () => useDocMutation("restoreDocVersion");
/** App only. Cannot be undone. */
export const useEmptyDocRecycle = () => useDocMutation("emptyDocRecycle");

/** Sends a document to the recycle folder. The undo brings it back. */
export function useDeleteDoc() {
  const { push } = useUndo();
  const refresh = useRefreshDocs();
  return useMutation<HostResult<"deleteDoc">, Error, HostParams<"deleteDoc">>({
    mutationFn: (params) => rpc.call("deleteDoc", params),
    onSuccess: (result, params) => {
      push({
        label: `Deleted ${quoted(result.path)}`,
        undo: async () => {
          await rpc.call("restoreDoc", { project: params.project, path: result.path });
          await refresh();
        },
      });
      return refresh();
    },
  });
}

// ---- Memories ----

export const useSaveMemory = () => useHostMutation("saveMemory");
export const useLinkMemories = () => useHostMutation("linkMemories");
export const useUnlinkMemories = () => useHostMutation("unlinkMemories");
export const useMergeMemories = () => useHostMutation("mergeMemories");
/** App only. Archived memories only. Cannot be undone. */
export const useDeleteMemoryForever = () => useHostMutation("deleteMemoryForever");
export const useRestoreMemoryVersion = () => useHostMutation("restoreMemoryVersion");

/** The newest version number of a memory, or null if the history can't be read. */
async function latestVersion(id: string): Promise<number | null> {
  try {
    const versions = await rpc.call("memoryHistory", { id });
    return versions.reduce((newest, v) => Math.max(newest, v.version), 0) || null;
  } catch {
    return null;
  }
}

function editLabel(params: UpdateMemoryInput, title: string): string {
  // A field passed as undefined is not changed, so it doesn't count.
  const fields = Object.entries(params)
    .filter(
      ([name, value]) =>
        value !== undefined && !["id", "reason", "expected_updated_at"].includes(name),
    )
    .map(([name]) => name);
  if (fields.length === 1 && fields[0] === "project") return `Moved ${quoted(title)}`;
  if (fields.length === 1 && fields[0] === "pinned") {
    return `${params.pinned ? "Pinned" : "Unpinned"} ${quoted(title)}`;
  }
  return `Edited ${quoted(title)}`;
}

/**
 * Edits a memory (text, kind, pin, or the project it is in). The undo restores the version that
 * was current before, as a new version, so the history only grows. A save that changed nothing
 * writes no version and pushes nothing. With `expected_updated_at`, a memory changed meanwhile
 * rejects with a `changed_elsewhere` error (see `isChangedElsewhere`).
 */
export function useUpdateMemory() {
  const { push } = useUndo();
  return useMutation<Memory, Error, UpdateMemoryInput>({
    mutationFn: async (params) => {
      const before = await latestVersion(params.id);
      const memory = await rpc.call("updateMemory", params);
      if (before !== null) {
        const after = await latestVersion(params.id);
        if (after !== null && after > before) {
          push({
            label: editLabel(params, memory.title),
            undo: async () => {
              await rpc.call("restoreMemoryVersion", {
                id: params.id,
                version: before,
                reason: "undo",
              });
            },
          });
        }
      }
      return memory;
    },
  });
}

export function useArchiveMemory() {
  const { push } = useUndo();
  return useMutation<Memory, Error, ForgetMemoryInput>({
    mutationFn: (params) => rpc.call("archiveMemory", params),
    onSuccess: (memory) =>
      push({
        label: `Archived ${quoted(memory.title)}`,
        undo: async () => void (await rpc.call("restoreMemory", { id: memory.id })),
      }),
  });
}

export function useRestoreMemory() {
  const { push } = useUndo();
  return useMutation<Memory, Error, HostParams<"restoreMemory">>({
    mutationFn: (params) => rpc.call("restoreMemory", params),
    onSuccess: (memory) =>
      push({
        label: `Restored ${quoted(memory.title)}`,
        undo: async () => void (await rpc.call("archiveMemory", { id: memory.id })),
      }),
  });
}

// ---- Projects ----

export const useCreateProject = () => useHostMutation("createProject");
export const useUpdateProject = () => useHostMutation("updateProject");
export const useLinkPath = () => useHostMutation("linkPath");
export const useUnlinkPath = () => useHostMutation("unlinkPath");
export const useUnignorePath = () => useHostMutation("unignorePath");

export function useArchiveProject() {
  const { push } = useUndo();
  return useMutation<HostResult<"archiveProject">, Error, HostParams<"archiveProject">>({
    mutationFn: (params) => rpc.call("archiveProject", params),
    onSuccess: (project, params) =>
      push({
        label: `Archived ${quoted(project.name)}`,
        undo: async () => void (await rpc.call("restoreProject", params)),
      }),
  });
}

export function useRestoreProject() {
  const { push } = useUndo();
  return useMutation<HostResult<"restoreProject">, Error, HostParams<"restoreProject">>({
    mutationFn: (params) => rpc.call("restoreProject", params),
    onSuccess: (project, params) =>
      push({
        label: `Restored ${quoted(project.name)}`,
        undo: async () => void (await rpc.call("archiveProject", params)),
      }),
  });
}

// ---- Sessions ----

export const useUpdateSession = () => useHostMutation("updateSession");

/**
 * Putting a summary job in the queue writes no row the change log carries (jobs are polled, see
 * queries.ts), so these two refresh the session on screen themselves.
 */
function useQueueSummary(method: "retrySummary" | "summarizeAgain") {
  const client = useQueryClient();
  return useMutation<HostResult<typeof method>, Error, HostParams<typeof method>>({
    mutationFn: (params) => rpc.call(method, params),
    onSuccess: () =>
      Promise.all(
        [["session"], ["sessions"], ["jobStatus"]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

/** Tries a failed (or missing) summary again. Rejects for a session with no transcript. */
export const useRetrySummary = () => useQueueSummary("retrySummary");
/** Writes the summary again from the whole transcript; the old one stays in the memory's history. */
export const useSummarizeAgain = () => useQueueSummary("summarizeAgain");

export function useArchiveSession() {
  const { push } = useUndo();
  return useMutation<HostResult<"archiveSession">, Error, HostParams<"archiveSession">>({
    mutationFn: (params) => rpc.call("archiveSession", params),
    onSuccess: (session) =>
      push({
        label: `Archived ${quoted(session.title)}`,
        undo: async () => void (await rpc.call("restoreSession", { id: session.id })),
      }),
  });
}

export function useRestoreSession() {
  const { push } = useUndo();
  return useMutation<HostResult<"restoreSession">, Error, HostParams<"restoreSession">>({
    mutationFn: (params) => rpc.call("restoreSession", params),
    onSuccess: (session) =>
      push({
        label: `Restored ${quoted(session.title)}`,
        undo: async () => void (await rpc.call("archiveSession", { id: session.id })),
      }),
  });
}
