import type { ProjectRamp, ProjectSummary } from "@kepler/backend/protocol";
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { IconPicker } from "../components/IconPicker";
import { ChevronIcon, ClearIcon, PlusIcon, ProjectsIcon, SearchIcon } from "../components/icons";
import { ProjectIcon } from "../components/ProjectIcon";
import { SelectionGlide } from "../components/SelectionGlide";
import { SortMenu } from "../components/ViewOptions";
import { useCreateProject, useRestoreProject } from "../data/mutations";
import { currentPlatform } from "../data/platform";
import { useMemories, useProjects, useRefreshProjects, useSessions } from "../data/queries";
import { leaveBehind } from "../shell/leaveBehind";
import { useMenuPresence } from "../shell/useMenuPresence";
import { projectStarIndex } from "../space/galaxy/stellar";
import { NEW_PROJECT, useAppState } from "../state/app-state";
import { RAMP_NAMES } from "../theme/tokens";
import { ABOUT_ME } from "./BulkBar";

import { parseDocTarget } from "./docs/tree-model";
import { ProjectPage } from "./ProjectPage";
import styles from "./ProjectsSheet.module.css";
import { dailyAdded, STRIP_DAYS } from "./projects/activity";
import { toBlueprint } from "./projects/blueprint";
import { PersonalRow, ProjectHeader, ProjectRow } from "./projects/ProjectRow";
import {
  chosenTopics,
  initialStart,
  StartingTopics,
  startProblem,
} from "./projects/StartingTopics";

import {
  firstUnusedRamp,
  memoriesLabel,
  type ProjectStats,
  sortForTiles,
  statsByProject,
} from "./projects-model";

import { SheetFrame } from "./SheetFrame";

const NO_STATS: ProjectStats = { memories: 0, sessions: 0, lastActivity: null };
const NO_DAYS: readonly number[] = new Array<number>(STRIP_DAYS).fill(0);

type View = "active" | "archived";
type Sort = "recent" | "name" | "memories";

const VIEWS: readonly { id: View; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "archived", label: "Archived" },
];

/** Recent: the newest activity first, projects nobody has touched last; ties by name. */
function sortProjects<T extends { name: string; memoryCount: number; id: string }>(
  projects: T[],
  sort: Sort,
  stats: ReadonlyMap<string | null, ProjectStats>,
): T[] {
  if (sort === "memories") return sortForTiles(projects);
  if (sort === "name") return [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const last = (p: T) => stats.get(p.id)?.lastActivity ?? "";
  return [...projects].sort(
    (a, b) => last(b).localeCompare(last(a)) || a.name.localeCompare(b.name),
  );
}

// Palette targets open the full page directly. In the index, rows expand in place.
export function ProjectsSheet() {
  const [{ sheetSeq }] = useAppState();
  // Each explicit navigation (including a repeated palette target) starts at its own target.
  return <ProjectRoute key={sheetSeq} />;
}

function ProjectRoute() {
  const [{ sheetTarget }, dispatch] = useAppState();
  // NEW_PROJECT opens the sheet on the New project form (the sidebar's + and All projects' button).
  const target = sheetTarget === NEW_PROJECT ? undefined : sheetTarget;
  const asked = target ? parseDocTarget(target) : null;
  // A direct project route should never subscribe to the entire library for index statistics.
  const page = asked?.projectId ?? target;
  if (page)
    return (
      <SheetFrame title="Projects" bare wide>
        <ProjectPage
          key={page}
          id={page}
          onBack={() => dispatch({ type: "closeSheet" })}
          initialDoc={asked}
        />
      </SheetFrame>
    );
  return <ProjectIndex />;
}
function ProjectIndex() {
  const [{ sheetTarget }, dispatch] = useAppState();
  const [pageId, setPageId] = useState<string | null>(null);
  const [creating, setCreating] = useState(sheetTarget === NEW_PROJECT);
  const [view, setView] = useState<View>("active");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const ids = useId();

  const projects = useProjects(true);
  const memories = useMemories();
  const sessions = useSessions();
  const stats = useMemo(
    () => statsByProject(memories.data ?? [], sessions.data ?? []),
    [memories.data, sessions.data],
  );
  const series = useMemo(() => dailyAdded(memories.data ?? []), [memories.data]);
  // A new project opens on its page at Knowledge, where its starting topics are (or will be).
  const openCreated = (id: string) =>
    dispatch({ type: "openSheet", sheet: "projects", target: id, projectTab: "knowledge" });

  if (creating && sheetTarget === NEW_PROJECT) {
    return (
      <NewProject
        projects={projects.data ?? []}
        onCreated={openCreated}
        onCancel={() => dispatch({ type: "closeSheet" })}
      />
    );
  }
  if (pageId !== null) {
    return (
      <SheetFrame title="Projects" bare wide>
        <ProjectPage key={pageId} id={pageId} onBack={() => setPageId(null)} />
      </SheetFrame>
    );
  }

  const all = projects.data ?? [];
  const needle = query.trim().toLowerCase();
  const matches = (p: ProjectSummary) =>
    needle === "" ||
    p.name.toLowerCase().includes(needle) ||
    p.description.toLowerCase().includes(needle);
  const active = all.filter((p) => !p.archived);
  // The host lists active projects in Space order (created_at, rowid), before any UI sort.
  const starIndices = new Map(active.map((p, i) => [p.id, projectStarIndex(i)]));
  const shown = sortProjects(active.filter(matches), sort, stats);
  const archived = sortProjects(
    all.filter((p) => p.archived && matches(p)),
    sort,
    stats,
  );
  // About me counts the sessions that belong to no project too, as its page lists them.
  const about = {
    ...(stats.get(null) ?? NO_STATS),
    sessions: (sessions.data ?? []).filter((s) => s.projectId === null).length,
  };
  // It is not a project, so a filter that is not part of its name hides it.
  const showSun = "about me".includes(needle);

  const loadError = projects.error ?? memories.error ?? sessions.error;
  const tabId = (v: View) => `${ids}-tab-${v}`;
  const panelId = `${ids}-panel`;

  return (
    <SheetFrame
      title="Projects"
      actions={
        !(creating && view === "active") && (
          <button
            type="button"
            className={controls.primary}
            onClick={() => {
              setView("active");
              setCreating(true);
            }}
          >
            <PlusIcon />
            New project
          </button>
        )
      }
    >
      <div className={styles.toolbar}>
        <Views view={view} onView={setView} tabId={tabId} panelId={panelId} />
        <label className={styles.search} data-empty={query === "" ? "" : undefined}>
          <SearchIcon />
          <input
            type="search"
            placeholder="Filter projects"
            aria-label="Filter projects"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Esc empties the filter first; with it empty, Esc is the window's again.
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query !== "" && (
            <button
              type="button"
              className={styles.clear}
              aria-label="Clear filter"
              onClick={() => setQuery("")}
            >
              <ClearIcon />
            </button>
          )}
        </label>

        <SortMenu
          name="Sort projects"
          value={sort}
          change={setSort}
          options={[
            { value: "recent", label: "Last active" },
            { value: "name", label: "Name" },
            { value: "memories", label: "Most memories" },
          ]}
        />
      </div>

      <div className={styles.body} role="tabpanel" id={panelId} aria-labelledby={tabId(view)}>
        {loadError ? (
          <p className={styles.empty} role="alert">
            {`Couldn't reach Memento's back end. ${loadError.message}`}
          </p>
        ) : projects.isPending || memories.isPending || sessions.isPending ? (
          <p role="status" className={styles.empty}>
            Loading projects…
          </p>
        ) : view === "archived" ? (
          <Archived projects={archived} filtered={needle !== ""} />
        ) : (
          <>
            {creating && (
              <NewProject
                projects={all}
                onCancel={() => setCreating(false)}
                onCreated={(id) => {
                  setCreating(false);
                  openCreated(id);
                }}
              />
            )}

            {shown.length > 0 && (
              <section className={styles.group} aria-labelledby={`${ids}-projects`}>
                <ProjectHeader id={`${ids}-projects`} count={shown.length} />
                <ul className={styles.list} aria-label="Projects">
                  {shown.map((p) => (
                    <ProjectRow
                      key={p.id}
                      project={p}
                      starIndex={starIndices.get(p.id) ?? 0}
                      stats={stats.get(p.id) ?? NO_STATS}
                      series={series.get(p.id) ?? NO_DAYS}
                      rows={memories.data ?? []}
                      onOpen={() => setPageId(p.id)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {!creating && shown.length === 0 && (!needle || !showSun) && (
              <p className={styles.empty}>
                {needle
                  ? "No project matches"
                  : "No projects yet. Choose New project to start one."}
              </p>
            )}
            {showSun && (
              <section aria-label="You">
                <PersonalRow stats={about} onOpen={() => setPageId(ABOUT_ME)} />
              </section>
            )}
          </>
        )}
      </div>
    </SheetFrame>
  );
}

// ---- Active | Archived ----

/** The two views as one tab strip: one Tab stop, the arrows move and choose, no animation. */
function Views({
  view,
  onView,
  tabId,
  panelId,
}: {
  view: View;
  onView(view: View): void;
  tabId(view: View): string;
  panelId: string;
}) {
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const to = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: VIEWS.length - 1,
    }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = (to + VIEWS.length) % VIEWS.length;
    const target = VIEWS[next];
    if (!target) return;
    onView(target.id);
    tabs.current[next]?.focus();
  };
  return (
    <div className={styles.views} role="tablist" aria-label="Projects shown">
      {currentPlatform() === "darwin" && <SelectionGlide />}
      {VIEWS.map((v, i) => {
        const on = view === v.id;
        return (
          <button
            key={v.id}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={tabId(v.id)}
            aria-selected={on}
            aria-controls={panelId}
            tabIndex={on ? 0 : -1}
            className={styles.view}
            onClick={() => onView(v.id)}
            onKeyDown={(event) => onKey(event, i)}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

// ---- New project ----

function NewProject({
  projects,
  onCancel,
  onCreated,
}: {
  projects: ProjectSummary[];
  onCancel(): void;
  onCreated(id: string): void;
}) {
  const create = useCreateProject();
  const refresh = useRefreshProjects();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (node.showModal) node.showModal();
    else node.open = true;
    node.querySelector("input")?.focus();
    return () => {
      leaveBehind(node);
      node.close?.();
    };
  }, []);
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // Shown as the default; only sent if the person picks one, so Kepler's own choice stands otherwise.
  const [picked, setPicked] = useState<ProjectRamp | null>(null);
  // Once all colours are taken, match the host's cycle, which counts archived projects too.
  const ramp =
    picked ??
    firstUnusedRamp(projects) ??
    RAMP_NAMES[projects.length % RAMP_NAMES.length] ??
    "slate-blue";
  const [icon, setIcon] = useState("folder");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const pickerAnchor = useMenuPresence(anchor);
  const draft = { name: name || "New project", surface: icon, color: ramp, id: "" };
  // Starting topics: blank by default, so a plain project is created exactly as before.
  const [start, setStart] = useState(initialStart);
  const topics = chosenTopics(start);
  const problem = startProblem(start);

  const submit = () => {
    if (name.trim() === "" || create.isPending || problem) return;
    create.mutate(
      {
        name: name.trim(),
        ...(description.trim() !== "" ? { description: description.trim() } : {}),
        color: ramp,
        surface: icon,
        ...(topics.length ? { blueprint: toBlueprint(topics) } : {}),
      },
      {
        onSuccess: (project) => {
          refresh();
          onCreated(project.id);
        },
      },
    );
  };

  return (
    <dialog
      ref={dialog}
      data-arrive="dialog"
      data-glass-pane=""
      className={styles.dialog}
      aria-modal="true"
      aria-label="New project"
      onCancel={(e) => {
        e.preventDefault();
        if (!create.isPending) onCancel();
      }}
    >
      <form
        className={styles.form}
        aria-label="New project"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          // Esc closes the form first; with no form, Esc is the window's again.
          if (event.key === "Escape") {
            event.stopPropagation();
            event.preventDefault();
            if (!create.isPending) onCancel();
          }
        }}
      >
        <div className={styles.formHead}>
          <ProjectsIcon /> Projects <ChevronIcon />
          <h1>New project</h1>
          <button
            className={controls.icon}
            type="button"
            disabled={create.isPending}
            aria-label="Close new project"
            onClick={onCancel}
          >
            <ClearIcon />
          </button>
        </div>
        <div className={styles.formWords}>
          <button
            type="button"
            className={controls.button}
            aria-label="Choose project icon and colour"
            onClick={(e) => setAnchor(e.currentTarget)}
          >
            <ProjectIcon project={draft} size="lg" />
          </button>
          {pickerAnchor && (
            <IconPicker
              leaving={!anchor}
              anchor={pickerAnchor}
              project={draft}
              onClose={() => setAnchor(null)}
              onDraft={(c, i) => {
                setPicked(c);
                setIcon(i);
              }}
            />
          )}
          <div className={styles.nameGroup}>
            <label className={styles.srOnly} htmlFor={nameId}>
              Name
            </label>
            <input
              id={nameId}
              className={styles.nameField}
              placeholder="Project name"
              value={name}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className={styles.descriptionGroup}>
            <label className={styles.srOnly} htmlFor={descriptionId}>
              Description <span aria-hidden="true">Optional</span>
            </label>
            <textarea
              id={descriptionId}
              className={styles.descriptionField}
              placeholder="What’s this project about?"
              rows={2}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <StartingTopics
            state={start}
            onChange={setStart}
            project={{ name, description }}
            disabled={create.isPending}
          />
          <div className={styles.formFoot}>
            {problem && topics.length === 0 && (
              <p className={styles.formNote} role="status">
                {problem}
              </p>
            )}
            <div className={styles.formActions}>
              <button
                type="button"
                className={controls.button}
                disabled={create.isPending}
                onClick={onCancel}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={controls.primary}
                disabled={create.isPending || name.trim() === "" || problem !== null}
              >
                Create project
              </button>
            </div>
          </div>
        </div>
        {create.isError && (
          <p className={controls.error} role="alert">
            {`Couldn't create it. ${create.error.message}`}
          </p>
        )}
      </form>
    </dialog>
  );
}

// ---- Archived ----

function Archived({ projects, filtered }: { projects: ProjectSummary[]; filtered: boolean }) {
  const restore = useRestoreProject();
  const refresh = useRefreshProjects();
  return (
    <section className={styles.archived} aria-label="Archived projects">
      {projects.length === 0 ? (
        <p className={styles.empty}>{filtered ? "No project matches" : "No archived projects."}</p>
      ) : (
        <ul className={styles.archivedList}>
          {projects.map((p) => (
            <li key={p.id} className={styles.archivedRow}>
              <ProjectIcon project={p} />
              <span className={styles.archivedName}>{p.name}</span>
              <span className={styles.help}>{memoriesLabel(p.memoryCount)}</span>
              <button
                type="button"
                className={controls.button}
                aria-label={`Restore ${p.name}`}
                disabled={restore.isPending}
                onClick={() => restore.mutate({ project: p.id }, { onSuccess: refresh })}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
      {restore.isError && (
        <p className={controls.error} role="alert">
          {`Couldn't restore it. ${restore.error.message}`}
        </p>
      )}
    </section>
  );
}
