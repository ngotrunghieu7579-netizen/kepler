import type { ProjectRamp, ProjectSummary } from "@kepler/backend/protocol";
import { useEffect, useId, useMemo, useState } from "react";
import controls from "../components/controls.module.css";
import { PlusIcon } from "../components/icons";
import { useCreateProject, useRestoreProject } from "../data/mutations";
import { useMemories, useProjects, useRefreshProjects, useSessions } from "../data/queries";
import { useAppState } from "../state/app-state";
import { ABOUT_ME } from "./BulkBar";
import { DocumentsPage } from "./docs/DocumentsPage";
import { parseDocTarget } from "./docs/tree-model";
import { PlanetSwatch } from "./PlanetSwatch";
import { ProjectPage } from "./ProjectPage";
import styles from "./ProjectsSheet.module.css";
import {
  firstUnusedRamp,
  memoriesLabel,
  memoriesNoun,
  type ProjectStats,
  sessionsNoun,
  sinceLabel,
  sortForTiles,
  statsByProject,
  swatchSize,
} from "./projects-model";
import { RampPicker } from "./RampPicker";
import { SheetFrame } from "./SheetFrame";

const NO_STATS: ProjectStats = { memories: 0, sessions: 0, lastActivity: null };

/**
 * The Projects sheet: About me first (the sun), then one full-width row per project, biggest
 * first. A row gives the name and description the sheet's width and lines the counts up in
 * columns, so projects read and compare at a glance. A row opens the project's page. The palette can open the sheet at a
 * project (`sheetTarget` is its id).
 */
export function ProjectsSheet() {
  const [{ sheetTarget, sheetSeq }] = useAppState();
  const asked = sheetTarget ? parseDocTarget(sheetTarget) : null;
  const [pageId, setPageId] = useState<string | null>(asked?.projectId ?? sheetTarget ?? null);
  /** The project's Documents view is showing, at this document (null: none picked). */
  const [docs, setDocs] = useState<{ path: string | null } | null>(
    asked ? { path: asked.path } : null,
  );
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  // The palette may name a project while the sheet is already open, the same one again included
  // (`sheetSeq`: after Back, opening the same document goes there).
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheetSeq is the trigger
  useEffect(() => {
    if (!sheetTarget) return;
    const doc = parseDocTarget(sheetTarget);
    setPageId(doc?.projectId ?? sheetTarget);
    setDocs(doc ? { path: doc.path } : null);
  }, [sheetTarget, sheetSeq]);

  const projects = useProjects(true);
  const memories = useMemories();
  const sessions = useSessions();
  const stats = useMemo(
    () => statsByProject(memories.data ?? [], sessions.data ?? []),
    [memories.data, sessions.data],
  );

  if (pageId !== null && docs) {
    return (
      <SheetFrame title="Projects" wide>
        <DocumentsPage projectId={pageId} initialPath={docs.path} onBack={() => setDocs(null)} />
      </SheetFrame>
    );
  }
  if (pageId !== null) {
    // A project's page is a dashboard (chart, tables, tabs): it takes the wide stage, like Documents.
    return (
      <SheetFrame title="Projects" wide>
        <ProjectPage
          id={pageId}
          onBack={() => setPageId(null)}
          onOpenDocs={(path) => setDocs({ path })}
        />
      </SheetFrame>
    );
  }

  const all = projects.data ?? [];
  const active = sortForTiles(all.filter((p) => !p.archived));
  const archived = all.filter((p) => p.archived);
  const about = stats.get(null) ?? NO_STATS;

  return (
    <SheetFrame title="Projects">
      <div className={styles.toolbar}>
        <button
          type="button"
          className={`${controls.button} ${styles.toggle}`}
          aria-pressed={showArchived}
          onClick={() => setShowArchived((on) => !on)}
        >
          Show archived
        </button>
        {!creating && (
          <button
            type="button"
            className={`${controls.button} ${styles.toggle} ${styles.newButton}`}
            onClick={() => setCreating(true)}
          >
            <PlusIcon />
            New project
          </button>
        )}
      </div>

      <div className={styles.body}>
        {projects.isError ? (
          <p className={styles.empty} role="alert">
            {`Couldn't reach Kepler's back end. ${projects.error.message}`}
          </p>
        ) : (
          <>
            {creating && (
              <NewProject
                projects={all}
                onCancel={() => setCreating(false)}
                onCreated={(id) => {
                  setCreating(false);
                  setPageId(id);
                }}
              />
            )}
            <ul className={styles.rows} aria-label="Projects">
              <Row
                ramp="sun"
                name="About me"
                description="What Claude knows about you, whichever project you're in."
                stats={about}
                onOpen={() => setPageId(ABOUT_ME)}
              />
              {active.map((p) => (
                <Row
                  key={p.id}
                  ramp={p.color}
                  name={p.name}
                  description={p.description}
                  stats={{ ...(stats.get(p.id) ?? NO_STATS), memories: p.memoryCount }}
                  onOpen={() => setPageId(p.id)}
                />
              ))}
            </ul>
          </>
        )}

        {projects.isSuccess && active.length === 0 && !creating && (
          <p className={styles.empty}>
            No projects yet. A project holds the memories, sessions and folders for one piece of
            work. Claude can start one, or you can.
          </p>
        )}

        {showArchived && <Archived projects={archived} />}
      </div>
    </SheetFrame>
  );
}

// ---- A row ----

function Row({
  ramp,
  name,
  description,
  stats,
  onOpen,
}: {
  ramp: ProjectRamp | "sun";
  name: string;
  description: string;
  stats: ProjectStats;
  onOpen(): void;
}) {
  const sun = ramp === "sun";
  // Planets still grow with their memories, but within a row's height.
  const planet = sun ? 36 : Math.round(20 + (swatchSize(stats.memories) - 36) / 3);
  return (
    <li className={styles.row} data-sun={sun ? "" : undefined}>
      <span className={styles.planet}>
        <PlanetSwatch ramp={ramp} size={planet} />
      </span>
      <div className={styles.words}>
        {/* The name is the row's button; its ::after covers the whole row. */}
        <button type="button" className={styles.open} onClick={onOpen}>
          {name}
        </button>
        {description.trim() !== "" && <p className={styles.description}>{description}</p>}
      </div>
      <p className={styles.counts}>
        <span className={styles.count}>
          <strong>{stats.memories.toLocaleString()}</strong> {memoriesNoun(stats.memories)}
        </span>
        <span className={styles.count}>
          {sun ? null : (
            <>
              <strong>{stats.sessions.toLocaleString()}</strong> {sessionsNoun(stats.sessions)}
            </>
          )}
        </span>
        <span className={styles.since}>
          {stats.lastActivity ? `Active ${sinceLabel(stats.lastActivity)}` : "Nothing yet"}
        </span>
      </p>
    </li>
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
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // Shown as the default; only sent if the person picks one, so Kepler's own choice stands otherwise.
  const [picked, setPicked] = useState<ProjectRamp | null>(null);
  const ramp = picked ?? firstUnusedRamp(projects);

  const submit = () => {
    if (name.trim() === "" || create.isPending) return;
    create.mutate(
      {
        name: name.trim(),
        ...(description.trim() !== "" ? { description: description.trim() } : {}),
        ...(picked ? { color: picked } : {}),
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
          onCancel();
        }
      }}
    >
      <div className={styles.formHead}>
        <span className={styles.formPlanet}>
          {ramp ? (
            <PlanetSwatch ramp={ramp} size={56} />
          ) : (
            <span className={styles.formPlanetEmpty} />
          )}
        </span>
        <div className={styles.formWords}>
          <label htmlFor={nameId} className={styles.srOnly}>
            Name
          </label>
          <input
            id={nameId}
            className={styles.nameField}
            placeholder="Project name"
            value={name}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the person just asked for this form
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
          <label htmlFor={descriptionId} className={styles.srOnly}>
            Description
          </label>
          <textarea
            id={descriptionId}
            className={styles.descriptionField}
            placeholder="What it's about, in a line or two"
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>
      <div className={styles.formFoot}>
        <RampPicker value={ramp} onChange={setPicked} label="Ramp" />
        <div className={styles.formActions}>
          <button type="button" className={controls.button} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className={controls.primary} disabled={name.trim() === ""}>
            Create project
          </button>
        </div>
      </div>
      {create.isError && (
        <p className={controls.error} role="alert">
          {`Couldn't create it. ${create.error.message}`}
        </p>
      )}
    </form>
  );
}

// ---- Archived ----

function Archived({ projects }: { projects: ProjectSummary[] }) {
  const restore = useRestoreProject();
  const refresh = useRefreshProjects();
  return (
    <section className={styles.archived} aria-label="Archived projects">
      <h2 className={styles.heading}>Archived</h2>
      {projects.length === 0 ? (
        <p className={styles.help}>No archived projects.</p>
      ) : (
        <ul className={styles.archivedList}>
          {projects.map((p) => (
            <li key={p.id} className={styles.archivedRow}>
              <PlanetSwatch ramp={p.color} size={18} />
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
