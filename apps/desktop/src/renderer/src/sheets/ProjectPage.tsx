import type {
  Memory,
  MemoryListRow,
  ProjectOverview,
  SessionRowView,
  UpdateProjectInput,
} from "@kepler/backend/protocol";
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActionMenu } from "../components/ActionMenu";
import controls from "../components/controls.module.css";
import { useIconPicker } from "../components/IconPicker";
import {
  ArchiveIcon,
  ChevronIcon,
  ComposeIcon,
  DocIcon,
  EditIcon,
  FavoriteIcon,
  FolderIcon,
  HandoffIcon,
  HomeIcon,
  MemoryIcon,
  PinIcon,
  PlusIcon,
  ProjectsIcon,
  SessionsIcon,
  SettingsIcon,
} from "../components/icons";
import { PaneToggle } from "../components/PaneToggle";
import { ProjectIcon } from "../components/ProjectIcon";
import { SelectionGlide } from "../components/SelectionGlide";
import { AGENT_INFO, agentKey, agentName } from "../data/agents";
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
import { type ProjectTab, ReportProjectTab, useAppState } from "../state/app-state";
import { useProjectFavorites } from "../state/project-favorites";
import { ABOUT_ME } from "./BulkBar";
import { DocumentsPage } from "./docs/DocumentsPage";
import { useWorkSummary } from "./handoffs/api";
import { HandoffsSheet } from "./handoffs/HandoffsSheet";
import styles from "./ProjectPage.module.css";
import { Knowledge } from "./project/knowledge/Knowledge";
import { ToolSlot, useProjectJump, useProjectValue } from "./project/ProjectBrowser";
import { Code, Overview, ProjectSkills, SessionsView } from "./project/Workspace";
import { sessionsLabel } from "./projects-model";
import { AgentGlyph } from "./sessions/AgentGlyph";

const tabs = [
  { id: "overview", label: "Overview" },
  { id: "sessions", label: "Sessions" },
  { id: "knowledge", label: "Knowledge" },
  { id: "handoffs", label: "Handoffs" },
  { id: "code", label: "Code" },
  { id: "skills", label: "Skills" },
  { id: "docs", label: "Docs" },
] as const;
type Tab = ProjectTab;

type Fields = Omit<UpdateProjectInput, "project">;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ProjectPage({
  id,
  onBack,
  parent = "Home",
  initialDoc,
}: {
  id: string;
  onBack(): void;
  /** Where Back leads: Home, or the list of projects it was opened from. */
  parent?: "Home" | "Projects";
  /** Opens the project's Documents view, at a document or with none picked. */
  initialDoc?: { path: string | null } | null;
}) {
  const about = id === ABOUT_ME;
  const overview = useProject(about ? null : id);
  return (
    <div className={styles.page}>
      {about ? (
        <AboutMe onBack={onBack} parent={parent} />
      ) : overview.isError ? (
        <p className={styles.empty} role="alert">
          {`Couldn't open this project. ${overview.error.message}`}
        </p>
      ) : overview.data ? (
        <Loaded overview={overview.data} onBack={onBack} parent={parent} initialDoc={initialDoc} />
      ) : (
        <p className={styles.empty}>Loading…</p>
      )}
    </div>
  );
}

function Loaded({
  overview,
  onBack,
  parent = "Home",
  initialDoc,
}: {
  overview: ProjectOverview;
  onBack(): void;
  /** Where Back leads: Home, or the list of projects it was opened from. */
  parent?: "Home" | "Projects";
  initialDoc?: { path: string | null } | null;
}) {
  const { project, paths, pinned, documents } = overview;
  const nameId = useId();
  const favorites = useProjectFavorites();
  const favorite = favorites.ids.includes(project.id);
  const icons = useIconPicker();
  const refresh = useRefreshProjects();
  const update = useUpdateProject();
  const archive = useArchiveProject();
  const memories = useMemories({ project: project.id });
  const sessions = useSessions({ project: project.id });
  const [error, setError] = useState<string | null>(null);

  const [{ projectTab }] = useAppState();
  const [tab, setTab] = useProjectValue<Tab>(
    project.id,
    "tab",
    "overview",
    initialDoc ? "docs" : projectTab,
  );
  const [doc, showDoc] = useState(initialDoc?.path ?? null);
  const [creating, create] = useState(false);
  useBackStep(() => {
    if (creating) create(false);
    else if (tab === "overview") onBack();
    else setTab("overview");
  });
  const agents = [...new Set(sessions.data?.map((row) => agentKey(row.client)) ?? [])];
  const [, dispatch] = useAppState();
  const title = (
    <div className={styles.words}>
      <h2 className={styles.name} aria-labelledby={nameId}>
        <InlineText
          textId={nameId}
          value={project.name}
          label="Name"
          required
          onSave={(name) => saveAsync(update, project.id, { name }, refresh)}
        />
      </h2>
    </div>
  );
  const createWork = () => {
    setTab("handoffs");
    create(true);
  };
  const settings = () => {
    create(false);
    setTab(tab === "settings" ? "overview" : "settings");
  };
  const mark = (size: "sm" | "lg") => (
    <button
      type="button"
      className={styles.iconButton}
      aria-label={`Change the icon of ${project.name}`}
      onClick={(e) => icons.open(project, e.currentTarget)}
    >
      <ProjectIcon project={project} size={size} />
    </button>
  );
  return (
    <>
      <header className={styles.identity} data-caption="">
        <button type="button" className={styles.parent} onClick={onBack}>
          {parent === "Home" ? <HomeIcon /> : <ProjectsIcon />}
          <span>{parent}</span>
        </button>
        <ChevronIcon />
        {tab === "overview" ? (
          <>
            <ProjectIcon project={project} />
            <span className={styles.crumb}>{project.name}</span>
          </>
        ) : (
          <>
            {mark("sm")}
            {title}
          </>
        )}
        <button
          type="button"
          className={styles.more}
          aria-pressed={favorite}
          aria-label="Favorite project"
          title={favorite ? "Remove from favorites" : "Add to favorites"}
          onClick={() => favorites.toggle(project.id)}
        >
          <FavoriteIcon filled={favorite} />
        </button>
        <ActionMenu
          name="Project actions"
          align="start"
          className={styles.more}
          entries={[
            {
              label: "Project settings",
              icon: <SettingsIcon />,
              run: () => {
                create(false);
                setTab("settings");
              },
            },
            {
              label: "Edit project details",
              icon: <EditIcon />,
              run: () => {
                create(false);
                setTab("overview");
                requestAnimationFrame(() =>
                  document.getElementById(nameId)?.closest("button")?.click(),
                );
              },
            },
            {
              label: paths.length ? "Open folder" : "Link a folder",
              icon: <FolderIcon />,
              run: () => {
                const path = paths[0];
                if (path) void window.kepler.openFolder(path).catch((e) => setError(message(e)));
                else {
                  create(false);
                  setTab("settings");
                }
              },
            },
            {
              label: "New memory",
              separator: true,
              icon: <ComposeIcon />,
              run: () => dispatch({ type: "newMemory", projectId: project.id }),
            },
            { label: "New handoff", icon: <HandoffIcon />, run: createWork },
            {
              label: "Documents",
              icon: <DocIcon />,
              run: () => {
                create(false);
                showDoc(null);
                setTab("docs");
              },
            },
          ]}
        />
        {icons.picker}
        <span className={styles.end} />
        <button
          type="button"
          className={styles.newWork}
          onClick={createWork}
          aria-label="New handoff"
          title="New handoff"
        >
          <PlusIcon />
          <span>New handoff</span>
        </button>
        <button
          type="button"
          aria-label="Project settings"
          title="Project settings"
          className={styles.more}
          aria-pressed={tab === "settings"}
          onClick={settings}
        >
          <SettingsIcon />
        </button>
      </header>
      {error && (
        <p className={`${controls.error} ${styles.error}`} role="alert">
          {error}
        </p>
      )}
      <ProjectTabs
        tab={tab}
        setTab={(next) => {
          create(false);
          showDoc(null);
          setTab(next);
        }}
        project={project.id}
        memories={memories}
        sessions={sessions}
        documents={documents}
        initialPath={doc}
        onOpenDoc={(path) => {
          showDoc(path);
          setTab("docs");
        }}
        creating={creating}
        stopCreating={() => create(false)}
        summary={
          <div className={styles.summary}>
            {mark("lg")}
            {title}
            <div className={styles.description}>
              <InlineText
                value={project.description}
                label="Description"
                multiline
                placeholder="Add a description"
                onSave={(description) => saveAsync(update, project.id, { description }, refresh)}
              />
            </div>
            <div className={styles.property}>
              <span className={styles.propertyKey}>Properties</span>
              <div className={styles.values}>
                <button type="button" onClick={() => setTab("knowledge")}>
                  <MemoryIcon />
                  {(memories.data ?? []).length}{" "}
                  {(memories.data ?? []).length === 1 ? "memory" : "memories"}
                </button>
                <button type="button" onClick={() => setTab("sessions")}>
                  <SessionsIcon />
                  {sessionsLabel(sessions.data?.length ?? 0)}
                </button>
                {agents.map((a) => (
                  <span key={a}>
                    <AgentGlyph client={a} size={16} />
                    {AGENT_INFO[a] ? agentName(a) : a}
                  </span>
                ))}
              </div>
            </div>
            <div className={styles.property}>
              <span className={styles.propertyKey}>Resources</span>
              <div className={styles.values}>
                <button
                  type="button"
                  className={styles.folder}
                  title={paths.join("\n") || "Link a folder"}
                  onClick={() => {
                    const path = paths[0];
                    if (!path) setTab("settings");
                    else void window.kepler.openFolder(path).catch((e) => setError(message(e)));
                  }}
                >
                  <FolderIcon />
                  <span>{paths[0] ?? "Link a folder"}</span>
                  {paths.length > 1 && <small>+{paths.length - 1}</small>}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    showDoc(null);
                    setTab("docs");
                  }}
                >
                  <DocIcon />
                  Documents
                </button>
              </div>
            </div>
          </div>
        }
        settings={
          <div className={styles.settings}>
            <section className={styles.group} aria-label="Project settings">
              <h3 className={styles.sectionTitle}>General</h3>
              <Row title="Description">
                <InlineText
                  value={project.description}
                  label="Description"
                  multiline
                  placeholder="Add a description"
                  onSave={(description) => saveAsync(update, project.id, { description }, refresh)}
                />
              </Row>
              <Row title="Icon and colour">
                <button
                  type="button"
                  className={controls.secondary}
                  onClick={(e) => icons.open(project, e.currentTarget)}
                >
                  <ProjectIcon project={project} />
                  Change icon and colour
                </button>
              </Row>
              <LinkedFolders projectId={project.id} paths={paths} onChanged={refresh} />
              <h3 className={styles.sectionTitle}>Agent context</h3>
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
            </section>
            <section className={styles.group} aria-label="Archive">
              <h3 className={styles.sectionTitle}>Manage project</h3>
              <Row
                title="Archive"
                help="Hide this project from the sidebar and briefings. You can restore it from Archived."
              >
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={archive.isPending}
                  onClick={() => archive.mutate({ project: project.id }, { onSuccess: onBack })}
                >
                  <ArchiveIcon /> Archive project
                </button>
                {archive.isError && (
                  <p className={controls.error} role="alert">
                    {`Couldn't archive it. ${archive.error.message}`}
                  </p>
                )}
              </Row>
            </section>
          </div>
        }
      />
    </>
  );
}

/** About me's page: the memories and sessions that belong to no project, without a project's settings. */
function AboutMe({ onBack, parent }: { onBack: () => void; parent: string }) {
  const [{ projectTab }, dispatch] = useAppState();
  const [tab, setTab] = useProjectValue<Tab>(
    null,
    "tab",
    "knowledge",
    projectTab === "sessions" || projectTab === "handoffs" ? projectTab : undefined,
  );
  useBackStep(() => (tab === "knowledge" ? onBack() : setTab("knowledge")));
  // The host filters by project id only, so About me is the rows with none.
  const all = useMemories();
  const allSessions = useSessions();
  const memories = useNoProject(all);
  const sessions = useNoProject(allSessions);
  return (
    <>
      <header className={styles.identity} data-caption="">
        <button type="button" className={styles.parent} onClick={onBack}>
          {parent === "Home" ? <HomeIcon /> : <ProjectsIcon />}
          <span>{parent}</span>
        </button>
        <ChevronIcon />
        <ProjectIcon project={null} />
        <div className={styles.words}>
          <h2 className={styles.name}>You &amp; General</h2>
        </div>

        <button
          type="button"
          className={controls.button}
          onClick={() =>
            dispatch({ type: "openSheet", sheet: "settings", target: "desktop-instructions" })
          }
        >
          Desktop instructions
        </button>
      </header>
      <ProjectTabs
        tab={tab}
        setTab={setTab}
        project={null}
        memories={memories}
        sessions={sessions}
      />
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

function ProjectTabs({
  tab,
  setTab,
  project,
  memories,
  sessions,
  documents,
  onOpenDoc,
  initialPath,
  summary,
  creating,
  stopCreating,
  settings,
}: {
  tab: Tab;
  setTab: (tab: Tab) => void;
  project: string | null;
  memories: Rows<MemoryListRow>;
  sessions: Rows<SessionRowView>;
  documents?: ProjectOverview["documents"];
  onOpenDoc?: (path: string | null) => void;
  settings?: ReactNode;
  initialPath?: string | null;
  summary?: ReactNode;
  creating?: boolean;
  stopCreating?: () => void;
}) {
  const report = useContext(ReportProjectTab);
  useLayoutEffect(() => {
    report(tab);
    return () => report(null);
  }, [report, tab]);
  const visible = project
    ? tabs
    : tabs.filter((t) => ["knowledge", "sessions", "handoffs"].includes(t.id));
  const [inspector, showInspector] = useProjectValue(project, "overview.inspector", true);
  const tabsId = useId();
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const handoffs = useWorkSummary(project);
  const jump = useProjectJump(project);
  const go = (next: "sessions" | "handoffs" | "docs" | "knowledge", id?: string) => {
    if (next === "docs") {
      onOpenDoc?.(id ?? null);
      return;
    }
    if (next === "knowledge") jump(next, id ?? "");
    else if (id) jump(next, id);
    setTab(next);
  };
  const session = (id: string) => go("sessions", id);
  /** Arrow keys move along the tabs, Home and End go to the ends. */
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const at = Array.from(event.currentTarget.querySelectorAll("button")).indexOf(event.target);
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % visible.length
        : event.key === "ArrowLeft"
          ? (at - 1 + visible.length) % visible.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? visible.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const id = visible[next]?.id ?? "overview";
    setTab(id);
    document.getElementById(`${tabsId}-${id}`)?.focus();
  };

  const rows = memories.data ?? [];
  const sessionRows = sessions.data ?? [];
  const count = {
    overview: null,
    sessions: sessionRows.length,
    knowledge: rows.length,
    handoffs: handoffs.data?.total,
    code: sessionRows.reduce((n, r) => n + (r.code?.length ?? 0), 0),
    skills: new Set(sessionRows.flatMap((r) => r.skills?.map((s) => s.skillId ?? s.name) ?? []))
      .size,
    docs: documents?.length,
  };
  const queries =
    tab === "overview" ? [memories, sessions] : [tab === "knowledge" ? memories : sessions];
  const failed = queries.find((q) => q.isError);
  const loading = queries.some((q) => q.isPending);

  return (
    <>
      <div className={styles.strip}>
        <div className={styles.tabs} role="tablist" aria-label="Project" onKeyDown={onTabKey}>
          {visible.map((t) => (
            <button
              key={t.id}
              id={`${tabsId}-${t.id}`}
              type="button"
              role="tab"
              aria-label={t.label}
              className={styles.tab}
              aria-selected={tab === t.id}
              aria-controls={`${tabsId}-panel`}
              tabIndex={tab === t.id || (tab === "settings" && t.id === "overview") ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {t.label} {!!count[t.id] && <small>{count[t.id]}</small>}
            </button>
          ))}
          <SelectionGlide />
        </div>
        {tab === "overview" &&
          (rows.some((r) => r.kind !== "session_summary") ||
            documents?.some((d) => !d.recycled)) && (
            <div className={styles.inspectorSwitch}>
              <PaneToggle name="Project resources" open={inspector} toggle={showInspector} />
            </div>
          )}
        <div ref={setTools} className={styles.tools} />
      </div>
      <ToolSlot.Provider value={tools}>
        <div
          key={tab}
          data-arrive="page"
          id={`${tabsId}-panel`}
          role="tabpanel"
          aria-labelledby={tab === "settings" ? undefined : `${tabsId}-${tab}`}
          aria-label={tab === "settings" ? "Project settings" : undefined}
          className={styles.panel}
        >
          {tab === "settings" ? (
            settings
          ) : tab === "docs" && project ? (
            <DocumentsPage projectId={project} initialPath={initialPath ?? null} />
          ) : tab === "handoffs" ? (
            <HandoffsSheet
              project={project ?? "general"}
              creatingHere={creating}
              stopCreating={stopCreating}
            />
          ) : failed ? (
            <p className={styles.empty} role="alert">
              Couldn’t load this view. {failed.error?.message}
            </p>
          ) : loading ? (
            <p className={styles.empty}>Loading…</p>
          ) : tab === "overview" ? (
            <Overview
              inspector={inspector}
              hasMemories={rows.length > 0}
              project={project}
              sessions={sessionRows}
              work={handoffs.data?.items ?? []}
              workStatus={handoffs.status}
              docs={documents ?? []}
              summary={summary}
              go={go}
            />
          ) : tab === "knowledge" ? (
            <Knowledge rows={rows} project={project} go={go} />
          ) : tab === "sessions" ? (
            <SessionsView project={project} sessions={sessionRows} />
          ) : tab === "code" ? (
            <Code project={project} sessions={sessionRows} go={session} />
          ) : (
            <ProjectSkills project={project} sessions={sessionRows} go={session} />
          )}
        </div>
      </ToolSlot.Provider>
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
  textId,
  value,
  label,
  onSave,
  multiline = false,
  required = false,
  placeholder,
}: {
  textId?: string;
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
        <span id={textId}>{shown === "" ? (placeholder ?? "") : shown}</span>
      </button>
    );
  }
  const Field = multiline ? "textarea" : "input";
  return (
    <>
      {textId && (
        <span hidden id={textId}>
          {shown}
        </span>
      )}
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
      help="Include pinned memories from these projects when a session starts here."
    >
      {others.length === 0 ? (
        <p className={styles.quiet}>There are no other projects yet.</p>
      ) : (
        <ul className={styles.box}>
          {others.map((p) => (
            <li key={p.id}>
              <label className={styles.check}>
                <ProjectIcon project={p} />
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
    <Row title="Linked folders" help="Sessions started in these folders are filed here.">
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
          <FolderIcon /> Link a folder…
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
    <Row title="Pinned memories" help="Included every time a session starts here.">
      {memories.length === 0 ? (
        <p className={styles.quiet}>
          <PinIcon /> No pinned memories
        </p>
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
