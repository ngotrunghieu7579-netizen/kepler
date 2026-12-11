import type {
  Memory,
  MemoryListRow,
  ProjectOverview,
  ProjectRamp,
  SessionRowView,
  UpdateProjectInput,
} from "@kepler/backend/protocol";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { BackIcon, PinIcon } from "../components/icons";
import {
  useArchiveProject,
  useLinkPath,
  useUnlinkPath,
  useUpdateMemory,
  useUpdateProject,
} from "../data/mutations";
import { platformWords } from "../data/platform";
import {
  useMemories,
  useProject,
  useProjects,
  useRefreshProjects,
  useSessions,
} from "../data/queries";
import { useBackStep } from "../shell/back-steps";
import { useAppState } from "../state/app-state";
import { ABOUT_ME } from "./BulkBar";
import { PlanetSwatch } from "./PlanetSwatch";
import styles from "./ProjectPage.module.css";
import { MemoriesTab } from "./project/MemoriesTab";
import { OverviewTab } from "./project/OverviewTab";
import { SessionsTab } from "./project/SessionsTab";
import type { DaySpan } from "./project-stats";
import { sessionsLabel } from "./projects-model";
import { RampPicker } from "./RampPicker";

type Tab = "overview" | "memories" | "sessions" | "settings";

const TABS: readonly { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "memories", label: "Memories" },
  { id: "sessions", label: "Sessions" },
  { id: "settings", label: "Settings" },
];

/** About me is not a project: no Settings (look, briefing scope, folders, archive) apply. */
const ABOUT_TABS = TABS.filter((t) => t.id !== "settings");

/** The surfaces a planet can be given by hand. Milestone 4 adds the set; until then only Automatic. */
const SURFACES: readonly string[] = [];

type Fields = Omit<UpdateProjectInput, "project">;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * One project: its name and description (click to edit) over four tabs. Overview (totals, the
 * memories-added chart by agent, the agents, kinds and recent activity), Memories (filter by kind,
 * agent and words; a row opens the reading panel), Sessions (a timeline by day) and Settings (look,
 * briefing scope, pinned memories, linked folders, Archive). `id` is a project's id, or ABOUT_ME
 * for About me (the memories in no project, without Settings); `onBack` returns to the rows.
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
  const about = id === ABOUT_ME;
  const overview = useProject(about ? null : id);
  const [{ webgl }, dispatch] = useAppState();
  useBackStep(onBack);
  return (
    <div className={styles.page}>
      <div className={styles.top}>
        <button type="button" className={controls.button} onClick={onBack}>
          <BackIcon />
          All projects
        </button>
        {webgl && (about || overview.data) && (
          // Closes the sheet and glides to the planet or the sun.
          <button
            type="button"
            className={controls.button}
            onClick={() => {
              if (about) {
                dispatch({ type: "closeSheet" });
                dispatch({ type: "focusSun" });
              } else dispatch({ type: "focusProject", id });
            }}
          >
            Show in space
          </button>
        )}
      </div>
      {about ? (
        <AboutMe />
      ) : overview.isError ? (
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
  const memories = useMemories({ project: project.id });
  const sessions = useSessions({ project: project.id });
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
        <button type="button" className={controls.primary} onClick={() => onOpenDocs(null)}>
          {documents.length > 0 ? `Open documents (${documents.length})` : "Open documents"}
        </button>
      </header>
      {error && (
        <p className={`${controls.error} ${styles.error}`} role="alert">
          {error}
        </p>
      )}
      <ProjectTabs
        tabs={TABS}
        memories={memories}
        sessions={sessions}
        documents={documents}
        onOpenDoc={onOpenDocs}
        settings={
          <div className={styles.settings}>
            <section className={styles.group} aria-label="Project settings">
              <Look
                color={project.color}
                surface={project.surface}
                onRamp={(color) => save({ color })}
                onSurface={(surface) => save({ surface })}
              />
              <BriefingScope
                projectId={project.id}
                briefWith={project.briefWith}
                onChange={(brief_with) =>
                  saveAsync(update, project.id, { brief_with }, refresh).catch((e: Error) => {
                    setError(`Couldn't save it. ${e.message}`);
                    // BriefingScope unticks the box again only when the save fails (C-M1).
                    throw e;
                  })
                }
              />
              <PinnedMemories memories={pinned} onChanged={refresh} />
              <LinkedFolders projectId={project.id} paths={paths} onChanged={refresh} />
            </section>
            <section className={styles.group} aria-label="Archive">
              <Row
                title="Archive"
                help="Hides the project and its memories from the space and from briefings. Nothing is deleted, and its linked folders stop matching."
              >
                <div className={styles.end}>
                  <button
                    type="button"
                    className={controls.secondary}
                    disabled={archive.isPending}
                    onClick={() => archive.mutate({ project: project.id }, { onSuccess: onBack })}
                  >
                    Archive project
                  </button>
                </div>
                {archive.isError && (
                  <p className={controls.error} role="alert">
                    {`Couldn't archive it. ${archive.error.message}`}
                  </p>
                )}
              </Row>
            </section>
            <p className={styles.saves}>Changes save as you make them.</p>
          </div>
        }
      />
    </>
  );
}

/** About me's page: the memories and sessions that belong to no project, without a project's settings. */
function AboutMe() {
  // The host filters by project id only, so About me is the rows with none.
  const all = useMemories();
  const allSessions = useSessions();
  const memories = useNoProject(all);
  const sessions = useNoProject(allSessions);
  return (
    <>
      <header className={styles.identity}>
        <PlanetSwatch ramp="sun" size={72} />
        <div className={styles.words}>
          <h2 className={styles.name}>About me</h2>
          <p className={styles.fixed}>What Claude knows about you, whichever project you're in.</p>
        </div>
      </header>
      <ProjectTabs tabs={ABOUT_TABS} memories={memories} sessions={sessions} />
    </>
  );
}

/** A query's rows that belong to no project, keeping its loading and error state. */
function useNoProject<T extends { projectId: string | null }>(query: Rows<T>): Rows<T> {
  const data = useMemo(() => query.data?.filter((row) => row.projectId === null), [query.data]);
  return { data, isError: query.isError, isPending: query.isPending, error: query.error };
}

interface Rows<T> {
  data?: T[];
  isError: boolean;
  isPending: boolean;
  error: Error | null;
}

/**
 * The tab bar and the open tab: Overview, Memories, Sessions, and Settings when `settings` is
 * given. Arrow keys move along the tabs (the WAI tabs pattern).
 */
function ProjectTabs({
  tabs,
  memories,
  sessions,
  documents,
  onOpenDoc,
  settings,
}: {
  tabs: readonly { id: Tab; label: string }[];
  memories: Rows<MemoryListRow>;
  sessions: Rows<SessionRowView>;
  documents?: ProjectOverview["documents"];
  onOpenDoc?(path: string | null): void;
  settings?: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [kind, setKind] = useState<Memory["kind"] | null>(null);
  const [span, setSpan] = useState<DaySpan | null>(null);
  const tabsId = useId();

  /** Arrow keys move along the tabs, Home and End go to the ends. */
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === tab);
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const id = tabs[next]?.id ?? "overview";
    setTab(id);
    document.getElementById(`${tabsId}-${id}`)?.focus();
  };

  const rows = memories.data ?? [];
  const sessionRows = sessions.data ?? [];
  const failed = memories.isError || sessions.isError;
  const loading = !failed && (memories.isPending || sessions.isPending);

  return (
    <>
      <div className={styles.tabs} role="tablist" aria-label="Project" onKeyDown={onTabKey}>
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`${tabsId}-${t.id}`}
            type="button"
            role="tab"
            className={styles.tab}
            aria-selected={tab === t.id}
            aria-controls={`${tabsId}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        key={tab}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${tab}`}
        className={styles.panel}
      >
        {tab === "settings" ? (
          settings
        ) : failed ? (
          <p className={styles.empty} role="alert">
            {`Couldn't load these memories and sessions. ${(memories.error ?? sessions.error)?.message ?? ""}`}
          </p>
        ) : loading ? (
          <p className={styles.empty}>Loading…</p>
        ) : tab === "overview" ? (
          <OverviewTab
            memories={rows}
            sessions={sessionRows}
            documents={documents}
            onOpenDoc={onOpenDoc}
            onPickKind={(k) => {
              setKind(k);
              setSpan(null);
              setTab("memories");
            }}
            onPickSpan={(s) => {
              setSpan(s);
              setKind(null);
              setTab("memories");
            }}
          />
        ) : tab === "memories" ? (
          <MemoriesTab
            memories={rows}
            sessions={sessionRows}
            kind={kind}
            onKind={setKind}
            span={span}
            onSpan={setSpan}
          />
        ) : (
          <SessionsTab sessions={sessionRows} memories={rows} />
        )}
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

/**
 * One setting: its name and what it does on the left, the control on the right (stacked when the
 * sheet is narrow). `group` makes it a fieldset, so its controls are named by the title;
 * `labelFor` makes the title the label of one control.
 */
function Row({
  title,
  help,
  group = false,
  labelFor,
  children,
}: {
  title: string;
  help?: ReactNode;
  group?: boolean;
  labelFor?: string;
  children: ReactNode;
}) {
  const words = help ? <p className={styles.rowHelp}>{help}</p> : null;
  if (group) {
    return (
      <fieldset className={styles.row}>
        <legend className={styles.srOnly}>{title}</legend>
        <div className={styles.rowWords} aria-hidden="true">
          <span className={styles.rowTitle}>{title}</span>
          {words}
        </div>
        <div className={styles.rowControl}>{children}</div>
      </fieldset>
    );
  }
  return (
    <div className={styles.row}>
      <div className={styles.rowWords}>
        {labelFor ? (
          <label htmlFor={labelFor} className={styles.rowTitle}>
            {title}
          </label>
        ) : (
          <h3 className={styles.rowTitle}>{title}</h3>
        )}
        {words}
      </div>
      <div className={styles.rowControl}>{children}</div>
    </div>
  );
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
  // A save is on its way: Enter then a blur (or a second Enter) doesn't save again (UI-45).
  const saving = useRef(false);
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  // The refreshed project has arrived, with this text or another (an Undo): it is what shows now.
  useEffect(() => {
    setSaved((was) => (was && was.from !== value ? null : was));
  }, [value]);

  const shown = saved && saved.from === value ? saved.text : value;
  const begin = () => {
    finished.current = false;
    setDraft(shown);
    setFailure(null);
    setEditing(true);
  };
  const commit = async () => {
    if (finished.current || saving.current) return;
    const next = draft.trim();
    if (next === shown || (required && next === "")) {
      finished.current = true;
      setEditing(false);
      return;
    }
    saving.current = true;
    try {
      await onSave(next);
      finished.current = true;
      // Only while the old text is still what the project says: refreshed already, it shows itself.
      if (latest.current === value) setSaved({ from: value, text: next });
      setEditing(false);
    } catch (error) {
      setFailure(`Couldn't save it. ${message(error)}`);
    } finally {
      saving.current = false;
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
      <Row
        title="Colour"
        help="The planet's colours in the space, and this project's colour across Kepler."
      >
        <RampPicker value={color} onChange={onRamp} />
      </Row>
      <Row
        title="Surface"
        labelFor={surfaceId}
        help="Automatic picks a surface from the project, so no two look alike."
      >
        <select
          id={surfaceId}
          className={`${controls.select} ${styles.select}`}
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
      </Row>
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
  onChange(ids: string[]): Promise<void>;
}) {
  const projects = useProjects();
  const others = (projects.data ?? []).filter((p) => p.id !== projectId);
  // Ticks show at once and are saved one after another, each the whole set as ticked then: a
  // second tick before the first is saved no longer loses the first (UI-29).
  const [ticked, setTicked] = useState<string[] | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const failed = useRef(false);
  const current = ticked ?? briefWith;
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...current, id] : current.filter((other) => other !== id);
    setTicked(next);
    waiting.current += 1;
    queue.current = queue.current
      .then(() => onChange(next))
      .catch(() => {
        failed.current = true;
      })
      .finally(() => {
        waiting.current -= 1;
        // A failed save shows the project's own list again (the page says why).
        if (waiting.current === 0 && failed.current) {
          failed.current = false;
          setTicked(null);
        }
      });
  };
  // Once the refreshed project arrives with nothing left to save, its own list is what shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new briefWith is the trigger
  useEffect(() => {
    if (waiting.current === 0) setTicked(null);
  }, [briefWith]);
  return (
    <Row
      title="Briefing scope"
      group
      help="A session here is briefed on this project's pinned memories, and on those of the projects you tick."
    >
      {others.length === 0 ? (
        <p className={styles.quiet}>There are no other projects yet.</p>
      ) : (
        <ul className={styles.box}>
          {others.map((p) => (
            <li key={p.id}>
              <label className={styles.check}>
                <PlanetSwatch ramp={p.color} size={16} />
                <span className={styles.grow}>{p.name}</span>
                <input
                  type="checkbox"
                  className={styles.tick}
                  checked={current.includes(p.id)}
                  onChange={(event) => toggle(p.id, event.target.checked)}
                />
              </label>
            </li>
          ))}
        </ul>
      )}
    </Row>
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
    <Row
      title="Linked folders"
      help="A Claude Code session started in one of these folders is filed under this project."
    >
      {paths.length > 0 && (
        <ul className={styles.box}>
          {paths.map((path) => (
            <li key={path} className={styles.item}>
              <span className={styles.path} title={path}>
                {path}
              </span>
              <span className={styles.actions}>
                <button type="button" className={styles.small} onClick={() => void open(path)}>
                  Open in {platformWords().fileManager}
                </button>
                <button type="button" className={styles.small} onClick={() => remove(path)}>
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
    </Row>
  );
}

// ---- Pinned memories and recent sessions ----

function PinnedMemories({ memories, onChanged }: { memories: Memory[]; onChanged(): void }) {
  const [, dispatch] = useAppState();
  const update = useUpdateMemory();
  const [error, setError] = useState<string | null>(null);
  return (
    <Row
      title="Pinned memories"
      help="Every briefing for this project starts with these. Pin a memory from its page or the Memories tab."
    >
      {memories.length === 0 ? (
        <p className={styles.quiet}>Nothing is pinned yet.</p>
      ) : (
        <ul className={styles.box}>
          {memories.map((m) => (
            <li key={m.id} className={styles.item}>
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
                className={styles.small}
                aria-label={`Unpin “${m.title}”`}
                disabled={update.isPending}
                onClick={() => {
                  setError(null);
                  update.mutate(
                    { id: m.id, pinned: false },
                    {
                      onSuccess: onChanged,
                      onError: (err) => setError(`Couldn't unpin it. ${err.message}`),
                    },
                  );
                }}
              >
                Unpin
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </Row>
  );
}
