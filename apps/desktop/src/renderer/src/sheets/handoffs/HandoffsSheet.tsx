import type { HandoffInputs } from "@kepler/backend/protocol";
import { useEffect, useRef, useState } from "react";
import { ActionMenu, choices, groupByChoice } from "../../components/ActionMenu";
import controls from "../../components/controls.module.css";
import {
  ArchiveIcon,
  BackIcon,
  ClearIcon,
  ClockIcon,
  DisplayIcon,
  FilterIcon,
  ListIcon,
  PlusIcon,
  PrivacyIcon,
  ProjectsIcon,
  SearchIcon,
} from "../../components/icons";
import { ProjectIcon } from "../../components/ProjectIcon";
import { SearchInput } from "../../components/SearchInput";
import { useProjects } from "../../data/queries";
import { useBackStep } from "../../shell/back-steps";
import { useAppState } from "../../state/app-state";
import { ABOUT_ME } from "../BulkBar";
import { type Entry, ProjectBrowser, useProjectValue } from "../project/ProjectBrowser";
import { useHandoffMenu } from "./actions";
import { relativeTime, useHandoff, useHandoffs } from "./api";
import { Editor } from "./Editor";
import s from "./Handoffs.module.css";
import { Author, Clip, PullLink, Ring, Status } from "./Marks";
import { Reader } from "./Reader";

type StateFilter = NonNullable<HandoffInputs["list"]["status"]> | "";
type Sort = HandoffInputs["list"]["sort"];
const groups = [
  ["attention", "Needs you"],
  ["in_progress", "In progress"],
  ["open", "Waiting for an agent"],
  ["draft", "Drafts"],
  ["completed", "Done"],
  ["archived", "Archived"],
] as const;

export function HandoffsSheet({
  project,
  creatingHere,
  stopCreating,
}: {
  project?: string;
  creatingHere?: boolean;
  stopCreating?: () => void;
}) {
  const owner = project ?? null;
  const projects = useProjects().data ?? [];
  const [filterProject, changeProject] = useProjectValue(owner, "handoffs.project", "");
  const all = !project && !filterProject;
  const [selected, choose] = useProjectValue(owner, "handoffs.selected", "");
  const [generalForm, toggleForm] = useState(false);
  const [{ sheetTarget }, dispatch] = useAppState();
  const input = useRef<HTMLInputElement>(null);
  const [query, search] = useProjectValue(owner, "handoffs.query", ""),
    [archive, setArchive] = useProjectValue(owner, "handoffs.archive", false);
  const [status, setStatus] = useProjectValue<StateFilter>(owner, "handoffs.status", "");
  const [offset, page] = useProjectValue(owner, "handoffs.offset", 0),
    [sort, setSort] = useProjectValue<Sort>(owner, "handoffs.sort", "updated");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const target = project ? undefined : sheetTarget;
  const creating = target?.startsWith("new:");
  const id = creating ? undefined : target;
  const scope =
    project ??
    (creating ? target?.slice(4) : id ? undefined : filterProject || undefined) ??
    "general";
  const detail = useHandoff(id);
  const list = useHandoffs(
    "list",
    {
      ...(all ? {} : scope === "general" ? { general: true } : { project: scope }),
      status: archive ? "archived" : status || undefined,
      query: query.trim() || undefined,
      sort,
      limit: 30,
      offset,
    },
    !target,
  );
  function back() {
    const parent = detail.data?.project_id ?? scope;
    dispatch({
      type: "openSheet",
      sheet: "projects",
      target: parent === "general" ? ABOUT_ME : parent,
      projectTab: "handoffs",
    });
  }
  function select(next: string | null) {
    if (!next) back();
    else if (next !== id) dispatch({ type: "openSheet", sheet: "handoffs", target: next });
  }
  const row = useHandoffMenu(select);
  if (target)
    return (
      <HandoffPage back={back}>
        {creating ? (
          <Editor key={target} project={scope} saved={select} cancel={back} />
        ) : (
          <Reader key={target} id={target} now={now} select={select} />
        )}
      </HandoffPage>
    );
  const rows = list.data?.items ?? [];
  if (creatingHere || generalForm) {
    const cancel = () => {
      stopCreating?.();
      toggleForm(false);
    };
    return (
      <div className={s.page}>
        <div className={s.read}>
          <Editor
            project={scope}
            cancel={cancel}
            saved={(next, destination) => {
              if (destination !== scope) {
                cancel();
                select(next);
                return;
              }
              search("");
              page(0);
              setArchive(false);
              setStatus("");
              choose(next);
              cancel();
            }}
          />
        </div>
      </div>
    );
  }
  const entries: Entry[] = [];
  function follow(next: string | null) {
    if (!next || rows.some((row) => row.id === next)) choose(next ?? "");
    else select(next);
  }
  for (const [key, label] of groups) {
    for (const h of rows) {
      if (
        (h.attention && ["open", "in_progress"].includes(h.status) ? "attention" : h.status) !== key
      )
        continue;
      const origin = projects.find((p) => p.id === h.project_id);
      entries.push({
        id: h.id,
        group: label,
        title: h.title,
        icon: <Status value={h.status} compact />,
        subtitle: (
          <span className={s.meta}>
            {all && (
              <span>
                <ProjectIcon project={origin ?? null} size="sm" />
                {origin?.name ?? (h.project_id ? "Project" : "General")}
              </span>
            )}
            <Author name={h.claimant?.agent ?? h.origin?.agent} />
            {h.attention}
            {h.attachment_count > 0 && (
              <>
                <Clip />
                {h.attachment_count}
              </>
            )}
          </span>
        ),
        meta:
          h.total > 0 ? (
            <>
              <Ring done={h.done} total={h.total} /> {h.done}/{h.total}
            </>
          ) : (
            relativeTime(h.updated_at, now)
          ),
        extra: h.pulls?.[0] && <PullLink pull={h.pulls[0]} />,
        menu: () => row.menu(h),
        detail: (
          <div className={s.page} data-handoff-reader="">
            <div className={s.read}>
              <Reader id={h.id} now={now} select={follow} />
            </div>
          </div>
        ),
      });
    }
  }
  function selectScope(next: string) {
    changeProject(next);
    page(0);
    choose("");
  }
  const projectOptions = [
    { value: "", label: "All projects", icon: <ProjectsIcon /> },
    { value: "general", label: "General", icon: <ProjectIcon project={null} /> },
    ...projects.map((p) => ({ value: p.id, label: p.name, icon: <ProjectIcon project={p} /> })),
  ];
  const states = [
    { value: "", label: "All handoffs", icon: <ListIcon /> },
    { value: "draft", label: "Drafts", icon: <Status value="draft" compact /> },
    { value: "open", label: "Open", icon: <Status value="open" compact /> },
    { value: "in_progress", label: "In progress", icon: <Status value="in_progress" compact /> },
    { value: "completed", label: "Completed", icon: <Status value="completed" compact /> },
    { value: "archived", label: "Archived", icon: <ArchiveIcon /> },
  ] satisfies { value: StateFilter; label: string; icon: React.ReactNode }[];
  const filterStatus = (next: StateFilter) => {
    page(0);
    choose("");
    setArchive(next === "archived");
    setStatus(next === "archived" ? "" : next);
  };
  const selectedStatus = archive ? "archived" : status;
  return (
    <>
      <ProjectBrowser
        name="handoffs"
        project={owner}
        entries={entries}
        selected={selected}
        onSelect={choose}
        tools={
          <>
            <SearchIcon />
            <SearchInput
              layout="inline"
              ref={input}
              type="search"
              placeholder="Search handoffs"
              aria-label="Search handoffs"
              value={query}
              onValue={(next) => {
                search(next);
                page(0);
              }}
            />
            {query && (
              <button
                type="button"
                data-search-clear=""
                aria-label="Clear search"
                title="Clear search"
                onClick={() => {
                  search("");
                  page(0);
                  input.current?.focus();
                }}
              >
                <ClearIcon />
              </button>
            )}
            {!project && filterProject && (
              <button
                data-filter=""
                type="button"
                aria-label="Remove project filter"
                onClick={() => selectScope("")}
              >
                {projectOptions.find((o) => o.value === filterProject)?.label ?? "Project"}
                <ClearIcon />
              </button>
            )}
            {selectedStatus && (
              <button
                data-filter=""
                type="button"
                aria-label="Remove status filter"
                onClick={() => filterStatus("")}
              >
                {states.find((o) => o.value === selectedStatus)?.label}
                <ClearIcon />
              </button>
            )}
          </>
        }
        actions={
          <>
            {(!project || project === "general") && (
              <button
                type="button"
                aria-label="New handoff"
                title="New handoff"
                onClick={() => (project ? toggleForm(true) : select(`new:${scope}`))}
              >
                <PlusIcon />
              </button>
            )}
            <button
              type="button"
              aria-label="Permissions"
              title="Permissions"
              onClick={() =>
                dispatch({ type: "openSheet", sheet: "settings", target: "handoff-access" })
              }
            >
              <PrivacyIcon />
            </button>
            <ActionMenu
              name="Handoff filters"
              icon={<FilterIcon />}
              active={!!selectedStatus || !!filterProject}
              entries={[
                ...(!project
                  ? [
                      groupByChoice(
                        "Project",
                        <ProjectsIcon />,
                        filterProject,
                        selectScope,
                        projectOptions,
                      ),
                    ]
                  : []),
                groupByChoice(
                  "Status",
                  <Status value="open" compact />,
                  selectedStatus,
                  filterStatus,
                  states,
                ),
              ]}
            />
            <ActionMenu
              name="Sort handoffs"
              icon={<DisplayIcon />}
              entries={choices<Sort & string>(
                sort ?? "updated",
                (value) => {
                  setSort(value);
                  page(0);
                },
                [
                  { value: "updated", label: "Last updated", icon: <ClockIcon /> },
                  { value: "created", label: "Newest first", icon: <ClockIcon /> },
                  { value: "title", label: "Title", icon: <ListIcon /> },
                ],
              )}
            />
          </>
        }
        empty={
          list.error ? (
            <p role="alert">
              {list.error.message}
              <button type="button" className={controls.secondary} onClick={() => list.refetch()}>
                Retry
              </button>
            </p>
          ) : list.isPending ? (
            <p>Loading handoffs…</p>
          ) : !rows.length ? (
            <p>
              {archive
                ? "No archived handoffs."
                : query
                  ? "No matching handoffs."
                  : "No handoffs yet. Start one to save an objective and the work that remains."}
            </p>
          ) : null
        }
        footer={
          (offset > 0 || list.data?.next_offset != null) && (
            <div className={s.actions}>
              <button
                type="button"
                className={controls.secondary}
                disabled={!offset}
                onClick={() => page(Math.max(0, offset - 30))}
              >
                Previous
              </button>
              <button
                type="button"
                className={controls.secondary}
                disabled={list.data?.next_offset == null}
                onClick={() => page(list.data?.next_offset ?? 0)}
              >
                Next
              </button>
            </div>
          )
        }
      />
      {row.dialog}
    </>
  );
}

function HandoffPage({ children, back }: { children: React.ReactNode; back: () => void }) {
  useBackStep(back);
  return (
    <main className={s.page} data-handoff-reader="">
      <div className={s.read}>
        <button type="button" className={controls.button} onClick={back}>
          <BackIcon />
          Back to project
        </button>
        {children}
      </div>
    </main>
  );
}
