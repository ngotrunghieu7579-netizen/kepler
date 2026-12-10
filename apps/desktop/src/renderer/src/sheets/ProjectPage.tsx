import type {
  Memory,
  ProjectOverview,
  ProjectRamp,
  UpdateProjectInput,
} from "@kepler/backend/protocol";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { BackIcon, PinIcon } from "../components/icons";
import {
  useArchiveProject,
  useLinkPath,
  useUnlinkPath,
  useUpdateMemory,
  useUpdateProject,
} from "../data/mutations";
import { useProject, useProjects, useRefreshProjects, useSessions } from "../data/queries";
import { formatDay } from "../panel/labels";
import { useAppState } from "../state/app-state";
import { PlanetSwatch } from "./PlanetSwatch";
import styles from "./ProjectPage.module.css";
import { sessionsLabel } from "./projects-model";
import { RampPicker } from "./RampPicker";

/** Recent sessions shown on the page; the Sessions sheet has them all. */
const RECENT_SESSIONS = 5;

/** Documents shown on the page; the Documents view has them all. */
const RECENT_DOCS = 5;

/** The surfaces a planet can be given by hand. Milestone 4 adds the set; until then only Automatic. */
const SURFACES: readonly string[] = [];

type Fields = Omit<UpdateProjectInput, "project">;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * One project: its name and description (click to edit), the planet's ramp and surface, which
 * other projects its briefing draws on, its linked folders, pinned memories, recent sessions,
 * and Archive. `id` may be a project's id; `onBack` returns to the tiles.
 */
export function ProjectPage({
  id,
  onBack,
  onOpenDocs,
}: {
  id: string;
  onBack(): void;
  /** Opens the project's Documents view, at a document or with none picked. */
  onOpenDocs(path: string | null): void;
}) {
  const overview = useProject(id);
  const [{ webgl }, dispatch] = useAppState();
  return (
    <div className={styles.page}>
      <div className={styles.top}>
        <button type="button" className={controls.button} onClick={onBack}>
          <BackIcon />
          All projects
        </button>
        {webgl && overview.data && (
          // Closes the sheet and glides to the planet (the reducer does both).
          <button
            type="button"
            className={controls.button}
            onClick={() => dispatch({ type: "focusProject", id })}
          >
            Show in space
          </button>
        )}
      </div>
      {overview.isError ? (
        <p className={styles.empty} role="alert">
          {`Couldn't open this project. ${overview.error.message}`}
        </p>
      ) : overview.data ? (
        <Loaded overview={overview.data} onBack={onBack} onOpenDocs={onOpenDocs} />
      ) : (
        <p className={styles.empty}>Loading…</p>
      )}
    </div>
  );
}

function Loaded({
  overview,
  onBack,
  onOpenDocs,
}: {
  overview: ProjectOverview;
  onBack(): void;
  onOpenDocs(path: string | null): void;
}) {
  const { project, paths, pinned, documents } = overview;
  const refresh = useRefreshProjects();
  const update = useUpdateProject();
  const archive = useArchiveProject();
  const [error, setError] = useState<string | null>(null);

  /** Saves some fields of the project; the failure is said in the page. */
  const save = (fields: Fields, then?: () => void) => {
    setError(null);
    update.mutate(
      { project: project.id, ...fields },
      {
        onSuccess: () => {
          refresh();
          then?.();
        },
        onError: (e) => setError(`Couldn't save it. ${e.message}`),
      },
    );
  };

  return (
    <>
      <header className={styles.identity}>
        <PlanetSwatch ramp={project.color} size={72} />
        <div className={styles.words}>
          <h2 className={styles.name}>
            <InlineText
              value={project.name}
              label="Name"
              required
              onSave={(name) => saveAsync(update, project.id, { name }, refresh)}
            />
          </h2>
          <InlineText
            value={project.description}
            label="Description"
            multiline
            placeholder="Add a description"
            onSave={(description) => saveAsync(update, project.id, { description }, refresh)}
          />
        </div>
      </header>
      {error && (
        <p className={`${controls.error} ${styles.error}`} role="alert">
          {error}
        </p>
      )}

      <div className={styles.columns}>
        <div className={styles.column}>
          <PinnedMemories memories={pinned} onChanged={refresh} />
          <Documents documents={documents} onOpen={onOpenDocs} />
          <RecentSessions projectId={project.id} />
        </div>
        <div className={styles.column}>
          <section className={styles.section}>
            <Look
              color={project.color}
              surface={project.surface}
              onRamp={(color) => save({ color })}
              onSurface={(surface) => save({ surface })}
            />
          </section>
          <BriefingScope
            projectId={project.id}
            briefWith={project.briefWith}
            onChange={(brief_with) => save({ brief_with })}
          />
          <LinkedFolders projectId={project.id} paths={paths} onChanged={refresh} />
          <section className={styles.section}>
            <h3 className={styles.heading}>Archive</h3>
            <p className={styles.help}>
              Hides the project and its memories from the space and from briefings. Nothing is
              deleted, and its linked folders stop matching.
            </p>
            <button
              type="button"
              className={controls.secondary}
              disabled={archive.isPending}
              onClick={() => archive.mutate({ project: project.id }, { onSuccess: onBack })}
            >
              Archive project
            </button>
            {archive.isError && (
              <p className={controls.error} role="alert">
                {`Couldn't archive it. ${archive.error.message}`}
              </p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

/** Awaits a save for InlineText, which needs to know whether to stay open. */
function saveAsync(
  update: ReturnType<typeof useUpdateProject>,
  project: string,
  fields: Fields,
  refresh: () => void,
): Promise<void> {
  return update.mutateAsync({ project, ...fields }).then(refresh);
}

// ---- Name and description ----

/**
 * Text you click to edit. Enter saves (Ctrl+Enter in a multi-line field), leaving the field
 * saves, Esc puts it back. A failed save keeps the field open and says why.
 */
function InlineText({
  value,
  label,
  onSave,
  multiline = false,
  required = false,
  placeholder,
}: {
  value: string;
  label: string;
  onSave(next: string): Promise<void>;
  multiline?: boolean;
  required?: boolean;
  placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [failure, setFailure] = useState<string | null>(null);
  /** The saved text, shown until the refreshed project arrives with it (`value` then differs from `from`). */
  const [saved, setSaved] = useState<{ from: string; text: string } | null>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  const shown = saved && saved.from === value ? saved.text : value;
  const begin = () => {
    finished.current = false;
    setDraft(shown);
    setFailure(null);
    setEditing(true);
  };
  const commit = async () => {
    if (finished.current) return;
    const next = draft.trim();
    if (next === shown || (required && next === "")) {
      finished.current = true;
      setEditing(false);
      return;
    }
    try {
      await onSave(next);
      finished.current = true;
      setSaved({ from: value, text: next });
      setEditing(false);
    } catch (error) {
      setFailure(`Couldn't save it. ${message(error)}`);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      // Esc puts the text back; it is not also the window's Esc.
      event.stopPropagation();
      finished.current = true;
      setEditing(false);
    } else if (event.key === "Enter" && (!multiline || event.ctrlKey)) {
      event.preventDefault();
      void commit();
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        className={styles.text}
        data-empty={shown === "" ? "" : undefined}
        data-multiline={multiline ? "" : undefined}
        aria-label={`Edit ${label.toLowerCase()}`}
        title="Click to edit"
        onClick={begin}
      >
        {shown === "" ? (placeholder ?? "") : shown}
      </button>
    );
  }
  const Field = multiline ? "textarea" : "input";
  return (
    <>
      <Field
        ref={field}
        className={`${controls.field} ${styles.edit}`}
        aria-label={label}
        value={draft}
        rows={multiline ? 3 : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => void commit()}
      />
      {failure && (
        <p className={controls.error} role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

// ---- Look: ramp and surface ----

function Look({
  color,
  surface,
  onRamp,
  onSurface,
}: {
  color: ProjectRamp;
  surface: string | null;
  onRamp(ramp: ProjectRamp): void;
  onSurface(surface: string | null): void;
}) {
  const surfaceId = useId();
  // A surface Claude set that isn't in the list is still shown, so it isn't lost by looking.
  const names = surface !== null && !SURFACES.includes(surface) ? [...SURFACES, surface] : SURFACES;
  return (
    <>
      <h3 className={styles.heading}>Look</h3>
      <RampPicker value={color} onChange={onRamp} />
      <div className={styles.surface}>
        <label htmlFor={surfaceId}>Surface</label>
        <select
          id={surfaceId}
          className={controls.select}
          value={surface ?? ""}
          onChange={(event) => onSurface(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">Automatic</option>
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <p className={styles.help}>
        Automatic picks a surface from the project, so no two look alike.
      </p>
    </>
  );
}

// ---- Briefing scope ----

function BriefingScope({
  projectId,
  briefWith,
  onChange,
}: {
  projectId: string;
  briefWith: string[];
  onChange(ids: string[]): void;
}) {
  const projects = useProjects();
  const others = (projects.data ?? []).filter((p) => p.id !== projectId);
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...briefWith, id] : briefWith.filter((other) => other !== id));
  return (
    <fieldset className={styles.section}>
      <legend className={styles.heading}>Briefing scope</legend>
      <p className={styles.help}>
        A session in this project is briefed on its own pinned memories and on the pinned memories
        of the projects you tick.
      </p>
      {others.length === 0 ? (
        <p className={styles.help}>There are no other projects yet.</p>
      ) : (
        <ul className={styles.plain}>
          {others.map((p) => (
            <li key={p.id}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={briefWith.includes(p.id)}
                  onChange={(event) => toggle(p.id, event.target.checked)}
                />
                <PlanetSwatch ramp={p.color} size={14} />
                {p.name}
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

// ---- Linked folders ----

function LinkedFolders({
  projectId,
  paths,
  onChanged,
}: {
  projectId: string;
  paths: string[];
  onChanged(): void;
}) {
  const link = useLinkPath();
  const unlink = useUnlinkPath();
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  const say = (text: string, failed = false) => setNote({ text, failed });

  const pick = async () => {
    setNote(null);
    try {
      const path = await window.kepler.pickFolder();
      if (path === null) return;
      const result = await link.mutateAsync({ project: projectId, path });
      onChanged();
      const filed =
        result.filedSessions > 0
          ? ` ${sessionsLabel(result.filedSessions)} in it ${result.filedSessions === 1 ? "is" : "are"} now filed here.`
          : "";
      const moved = result.movedFrom ? ` It was linked to ${result.movedFrom}.` : "";
      say(`Linked ${result.path}.${moved}${filed}`);
    } catch (error) {
      say(`Couldn't link it. ${message(error)}`, true);
    }
  };
  const open = async (path: string) => {
    setNote(null);
    try {
      await window.kepler.openFolder(path);
    } catch (error) {
      say(message(error), true);
    }
  };
  const remove = (path: string) => {
    setNote(null);
    unlink.mutate(
      { project: projectId, path },
      { onSuccess: onChanged, onError: (e) => say(`Couldn't unlink it. ${e.message}`, true) },
    );
  };

  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Linked folders</h3>
      <p className={styles.help}>
        A Claude Code session started in one of these is filed under this project.
      </p>
      {paths.length > 0 && (
        <ul className={styles.plain}>
          {paths.map((path) => (
            <li key={path} className={styles.folder}>
              <span className={styles.path}>{path}</span>
              <span className={styles.actions}>
                <button type="button" className={controls.button} onClick={() => void open(path)}>
                  Open in Explorer
                </button>
                <button type="button" className={controls.button} onClick={() => remove(path)}>
                  Unlink
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button type="button" className={controls.secondary} onClick={() => void pick()}>
          Link a folder…
        </button>
      </div>
      {note && (
        <p className={controls.error} role={note.failed ? "alert" : "status"}>
          {note.text}
        </p>
      )}
    </section>
  );
}

// ---- Pinned memories and recent sessions ----

function PinnedMemories({ memories, onChanged }: { memories: Memory[]; onChanged(): void }) {
  const [, dispatch] = useAppState();
  const update = useUpdateMemory();
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Pinned memories</h3>
      <p className={styles.help}>What goes into the briefing for this project.</p>
      {memories.length === 0 ? (
        <p className={styles.help}>Nothing is pinned. Pin a memory to put it in every briefing.</p>
      ) : (
        <ul className={styles.plain}>
          {memories.map((m) => (
            <li key={m.id} className={styles.pinned}>
              <button
                type="button"
                className={styles.memory}
                onClick={() => dispatch({ type: "selectMemory", id: m.id })}
              >
                <PinIcon />
                <span className={styles.memoryTitle}>{m.title}</span>
              </button>
              <button
                type="button"
                className={controls.button}
                aria-label={`Unpin “${m.title}”`}
                onClick={() => update.mutate({ id: m.id, pinned: false }, { onSuccess: onChanged })}
              >
                Unpin
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The most recently changed documents, and the way into the Documents view. */
function Documents({
  documents,
  onOpen,
}: {
  documents: ProjectOverview["documents"];
  onOpen(path: string | null): void;
}) {
  const recent = useMemo(
    () =>
      [...documents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT_DOCS),
    [documents],
  );
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Documents</h3>
      {documents.length === 0 ? (
        <p className={styles.help}>
          No documents yet. Plans, specs and notes for this project are kept as Markdown files that
          you and Claude both read and write.
        </p>
      ) : (
        <ul className={styles.plain}>
          {recent.map((d) => (
            <li key={d.path} className={styles.session}>
              <button type="button" className={styles.memory} onClick={() => onOpen(d.path)}>
                <span className={styles.memoryTitle}>{d.title}</span>
              </button>
              <span className={styles.when}>{formatDay(d.updatedAt)}</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={controls.secondary} onClick={() => onOpen(null)}>
        {documents.length > RECENT_DOCS ? `All ${documents.length} documents` : "Open documents"}
      </button>
    </section>
  );
}

function RecentSessions({ projectId }: { projectId: string }) {
  const sessions = useSessions();
  const recent = useMemo(
    () =>
      (sessions.data ?? [])
        .filter((s) => s.projectId === projectId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, RECENT_SESSIONS),
    [sessions.data, projectId],
  );
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Recent sessions</h3>
      {recent.length === 0 ? (
        <p className={styles.help}>No sessions in this project yet.</p>
      ) : (
        <ul className={styles.plain}>
          {recent.map((s) => (
            <li key={s.id} className={styles.session}>
              <span className={styles.sessionTitle}>{s.title}</span>
              <span className={styles.when}>{formatDay(s.startedAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
