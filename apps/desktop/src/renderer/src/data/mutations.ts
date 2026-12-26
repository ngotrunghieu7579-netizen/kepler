// What the screens write. Each hook is a TanStack mutation over one host method. The host
// reports every write as a change, which refreshes the queries (see queries.ts), so these
// don't touch the cache. Edits, archives and restores also push their inverse onto the undo
// stack. Deleting forever, merging and unlinking push nothing: there is no clean way back.
import type {
  DocCurrent,
  ForgetMemoryInput,
  HostMethod,
  LinkView,
  Memory,
  Project,
  UpdateMemoryInput,
  UpdateProjectInput,
} from "@kepler/backend/protocol";
import {
  type MutationState,
  useIsMutating,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { rpc } from "../host";
import { type HostParams, type HostResult, RpcError } from "../rpc";
import { setProjectIconColorShown, showsProjectIconColor } from "../state/project-icon-color";
import { alsoMoved, moveSession } from "./session-move";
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

/**
 * A long call (a backup, an export, a scan) whose state lives in the query client, not in the
 * page (G-18): leaving a Settings page and coming back still shows it running and keeps its
 * button off, and the last answer stays. `onSettled` runs even if the page has gone.
 */
export function useLongCall<M extends HostMethod>(method: M, onSettled?: () => void) {
  const mutationKey = ["long", method];
  const mutation = useMutation<HostResult<M>, Error, HostParams<M>>({
    mutationKey,
    mutationFn: (params) => rpc.call(method, params),
    onSettled,
  });
  const isPending = useIsMutating({ mutationKey }) > 0;
  const last = useMutationState({
    filters: { mutationKey },
    select: (m) => m.state as MutationState<HostResult<M>, Error, HostParams<M>>,
  }).at(-1);
  return {
    mutate: mutation.mutate,
    isPending,
    data: last?.status === "success" ? last.data : undefined,
    error: last?.status === "error" ? last.error : null,
    variables: last?.variables,
  };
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

/** Takes a document out of the recycle folder. The undo sends it back. UI-17. */
export function useRestoreDoc() {
  const { push } = useUndo();
  const refresh = useRefreshDocs();
  return useMutation<HostResult<"restoreDoc">, Error, HostParams<"restoreDoc">>({
    mutationFn: (params) => rpc.call("restoreDoc", params),
    onSuccess: (result, params) => {
      push({
        label: `Restored ${quoted(result.path)}`,
        undo: async () => {
          await rpc.call("deleteDoc", { project: params.project, path: result.path });
          await refresh();
        },
      });
      return refresh();
    },
  });
}

/**
 * Makes an old version of a document the current one, as a new version. The undo does the same
 * with the version that was current before. UI-17.
 */
export function useRestoreDocVersion() {
  const { push } = useUndo();
  const refresh = useRefreshDocs();
  return useMutation<HostResult<"restoreDocVersion">, Error, HostParams<"restoreDocVersion">>({
    mutationFn: (params) => rpc.call("restoreDocVersion", params),
    onSuccess: (result, params) => {
      const before = result.version - 1;
      if (before >= 1) {
        push({
          label: `Restored version ${params.version} of ${quoted(result.path)}`,
          undo: async () => {
            await rpc.call("restoreDocVersion", {
              project: params.project,
              path: result.path,
              version: before,
            });
            await refresh();
          },
        });
      }
      return refresh();
    },
  });
}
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

/**
 * The link kinds already between two ends, so an undo can put them back: the host's unlink
 * removes every kind from one end to the other.
 */
type LinkKind = LinkView["kind"];
type LinkEnds = HostParams<"unlinkMemories"> & { kinds: readonly LinkKind[] };

/**
 * Puts removed links back as they were: each keeps the stamp it was recorded with ("Version 2,
 * when recorded", and "dependency changed" with it), which linking again would replace with now.
 */
async function relink(from: string, to: string, kinds: readonly LinkKind[]) {
  if (kinds.length)
    await rpc.call("restoreLinks", { links: kinds.map((kind) => ({ from, to, kind })) });
}

/**
 * Links two memories. `existing`: the kinds already from `from` to `to`. The undo takes the new
 * link away and leaves those. UI-17.
 */
export function useLinkMemories() {
  const { push } = useUndo();
  return useMutation<
    HostResult<"linkMemories">,
    Error,
    HostParams<"linkMemories"> & { existing?: readonly LinkKind[]; title?: string }
  >({
    mutationFn: ({ existing: _e, title: _t, ...params }) => rpc.call("linkMemories", params),
    onSuccess: (link, { from, to, existing = [], title }) =>
      push({
        label: `Linked ${quoted(title ?? link.title)}`,
        undo: async () => {
          await rpc.call("unlinkMemories", { from, to });
          await relink(from, to, existing);
        },
      }),
  });
}

/** Removes the links from one memory to another. The undo puts each kind back. UI-17. */
export function useUnlinkMemories() {
  const { push } = useUndo();
  return useMutation<HostResult<"unlinkMemories">, Error, LinkEnds & { title?: string }>({
    mutationFn: ({ from, to }) => rpc.call("unlinkMemories", { from, to }),
    onSuccess: (_result, { from, to, kinds, title }) =>
      push({
        label: title ? `Removed the link to ${quoted(title)}` : "Removed a link",
        undo: () => relink(from, to, kinds),
      }),
  });
}
/** Stops watching a file a memory relies on. */
export function useForgetFile() {
  const { notify } = useUndo();
  return useMutation<HostResult<"unlinkMemories">, Error, { from: string; path: string }>({
    mutationFn: ({ from, path }) =>
      rpc.call("unlinkMemories", { from, to: path, kind: "depends_on" }),
    onSuccess: () => notify("Memento no longer watches this file for this memory."),
  });
}
export const useMergeMemories = () => useHostMutation("mergeMemories");
/** App only. Archived memories only. Cannot be undone. */
export const useDeleteMemoryForever = () => useHostMutation("deleteMemoryForever");
export const useRestoreMemoryVersion = () => useHostMutation("restoreMemoryVersion");

/** The fields an edit can change, as a memory has them. */
const EDIT_FIELDS = ["title", "body", "kind", "projectId", "pinned"] as const;
type EditField = (typeof EDIT_FIELDS)[number];
type EditValues = Partial<Pick<Memory, EditField>>;

/** What `before` had that `after` doesn't: the fields this edit changed, with their old values. */
function changedFields(before: Memory, after: Memory): { old: EditValues; now: EditValues } {
  const old: EditValues = {};
  const now: EditValues = {};
  for (const field of EDIT_FIELDS) {
    if (before[field] !== after[field]) {
      Object.assign(old, { [field]: before[field] });
      Object.assign(now, { [field]: after[field] });
    }
  }
  return { old, now };
}

function editLabel(changed: EditValues, title: string): string {
  const fields = Object.keys(changed);
  if (fields.length === 1 && fields[0] === "projectId") return `Moved ${quoted(title)}`;
  if (fields.length === 1 && fields[0] === "pinned") {
    return `${changed.pinned ? "Unpinned" : "Pinned"} ${quoted(title)}`;
  }
  return `Edited ${quoted(title)}`;
}

/** The memory as it is now, or null if it can't be read. */
async function readMemory(id: string): Promise<Memory | null> {
  try {
    return (await rpc.call("getMemory", { id })).memory;
  } catch {
    return null;
  }
}

/**
 * Edits a memory (text, kind, pin, or the project it is in). The undo puts back only the fields
 * this edit changed, and only those still as this edit left them: a change Claude made since, to
 * the same memory, stays (UI-18). It is a new version, so the history only grows. A save that
 * changed nothing pushes nothing. When the memory can't be read first, the edit is saved without
 * an Undo, and the toast says so (UI-43). With `expected_updated_at`, a memory changed meanwhile
 * rejects with a `changed_elsewhere` error (see `isChangedElsewhere`). The editor sends the kind
 * of change the user picked (`change`, with its `reason`) as it is; the undo is always a revision.
 */
export function useUpdateMemory() {
  const { push, notify } = useUndo();
  return useMutation<Memory, Error, UpdateMemoryInput>({
    mutationFn: async (params) => {
      const before = await readMemory(params.id);
      const memory = await rpc.call("updateMemory", params);
      if (!before) {
        notify(`Saved ${quoted(memory.title)}. This change can't be undone from here.`);
        return memory;
      }
      const { old, now } = changedFields(before, memory);
      if (Object.keys(old).length === 0) return memory;
      push({
        label: editLabel(old, memory.title),
        undo: async () => {
          const current = await readMemory(params.id);
          if (!current) throw new Error("Couldn't read the memory to undo the change.");
          // Only what is still as this edit left it goes back.
          const back: UpdateMemoryInput = { id: params.id, reason: "undo" };
          let any = false;
          for (const field of EDIT_FIELDS) {
            if (!(field in old) || current[field] !== now[field]) continue;
            any = true;
            if (field === "projectId") back.project = old.projectId ?? null;
            else Object.assign(back, { [field]: old[field] });
          }
          if (!any) throw new Error("It was changed again since, so there is nothing to undo.");
          await rpc.call("updateMemory", back);
        },
      });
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

/** A project's fields an edit can change, by the name `updateProject` takes. */
const PROJECT_FIELDS = {
  name: "name",
  description: "description",
  color: "color",
  surface: "surface",
  brief_with: "briefWith",
} as const satisfies Record<string, keyof Project>;
type ProjectField = keyof typeof PROJECT_FIELDS;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function projectLabel(fields: ProjectField[], before: Project, after: Project): string {
  if (fields.length === 1 && fields[0] === "name") {
    return `Renamed ${quoted(before.name)} to ${quoted(after.name)}`;
  }
  if (fields.length === 1 && fields[0] === "brief_with") {
    return `Changed the briefing scope of ${quoted(after.name)}`;
  }
  return `Changed ${quoted(after.name)}`;
}

/**
 * Edits a project (name, description, look, briefing scope). The undo puts back only what this
 * edit changed, and only what is still as it left it. Unreadable first: saved, without Undo, and
 * said so. UI-17.
 */
export function useUpdateProject(iconProjectId?: string) {
  const { push, notify } = useUndo();
  return useMutation<Project, Error, UpdateProjectInput & { showIconColor?: boolean }>({
    // Keep rapid colour, symbol and Reset choices in the order they were made.
    scope: iconProjectId ? { id: `project-icon:${iconProjectId}` } : undefined,
    mutationFn: async ({ showIconColor, ...params }) => {
      const read = async () => {
        try {
          return (await rpc.call("getProject", { project: params.project })).project;
        } catch {
          return null;
        }
      };
      const before = await read();
      const wasShown = showsProjectIconColor(params.project);
      const visibilityChanged = showIconColor !== undefined && showIconColor !== wasShown;
      // Switching between the saved colour and neutral is local, with no project write.
      const localOnly = showIconColor !== undefined && Object.keys(params).length === 1;
      if (localOnly && !before) throw new Error("Couldn't read the project.");
      const after = localOnly && before ? before : await rpc.call("updateProject", params);
      if (visibilityChanged) setProjectIconColorShown(params.project, showIconColor);
      if (!before) {
        notify(`Saved ${quoted(after.name)}. This change can't be undone from here.`);
        return after;
      }
      const fields = (Object.keys(PROJECT_FIELDS) as ProjectField[]).filter(
        (f) => !same(before[PROJECT_FIELDS[f]], after[PROJECT_FIELDS[f]]),
      );
      if (fields.length === 0 && !visibilityChanged) return after;
      push({
        label: projectLabel(fields, before, after),
        undo: async () => {
          const now = await read();
          if (!now) throw new Error("Couldn't read the project to undo the change.");
          const back: UpdateProjectInput = { project: params.project };
          const still = fields.filter((f) =>
            same(now[PROJECT_FIELDS[f]], after[PROJECT_FIELDS[f]]),
          );
          const undoVisibility =
            visibilityChanged && showsProjectIconColor(params.project) === showIconColor;
          if (still.length === 0 && !undoVisibility) {
            throw new Error("It was changed again since, so there is nothing to undo.");
          }
          for (const f of still) Object.assign(back, { [f]: before[PROJECT_FIELDS[f]] });
          if (still.length) await rpc.call("updateProject", back);
          if (undoVisibility) setProjectIconColorShown(params.project, wasShown);
        },
      });
      return after;
    },
  });
}

/**
 * Links a folder to a project. The undo unlinks it, and gives it back to the project it was
 * linked to before, if any. Sessions it filed here are filed again only as far as that link does
 * (the host files a folder's sessions on linking). UI-17.
 */
export function useLinkPath() {
  const { push } = useUndo();
  return useMutation<HostResult<"linkPath">, Error, HostParams<"linkPath">>({
    mutationFn: (params) => rpc.call("linkPath", params),
    onSuccess: (result, params) =>
      push({
        label: `Linked ${result.path}`,
        undo: async () => {
          await rpc.call("unlinkPath", { project: params.project, path: result.path });
          if (result.movedFrom) {
            await rpc.call("linkPath", { project: result.movedFrom, path: result.path });
          }
        },
      }),
  });
}

/** Unlinks a folder. The undo links it again. UI-17. */
export function useUnlinkPath() {
  const { push } = useUndo();
  return useMutation<HostResult<"unlinkPath">, Error, HostParams<"unlinkPath">>({
    mutationFn: (params) => rpc.call("unlinkPath", params),
    onSuccess: (_result, params) =>
      push({
        label: `Unlinked ${params.path}`,
        undo: async () => void (await rpc.call("linkPath", params)),
      }),
  });
}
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

/**
 * Changes a session (its project, which moves the memories taken from it too). Moving it pushes
 * an undo that moves it back, when the session's project could be read first. UI-17.
 */
export function useUpdateSession() {
  const { push } = useUndo();
  return useMutation<HostResult<"updateSession">, Error, HostParams<"updateSession">>({
    mutationFn: async (params) => {
      // A move is read first and put back memory by memory (session-move.ts).
      if (params.project === undefined) return rpc.call("updateSession", params);
      const { result, move } = await moveSession({ ...params, project: params.project });
      if (move) {
        push({
          label: `Moved ${quoted(result.session.title)}${alsoMoved(move.others)}`,
          undo: move.undo,
        });
      }
      return result;
    },
  });
}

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
