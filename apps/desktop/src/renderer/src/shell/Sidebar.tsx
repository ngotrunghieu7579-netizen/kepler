import type { ProjectSummary } from "@kepler/backend/protocol";
import { type ReactNode, useRef, useState } from "react";
import { ActionMenu } from "../components/ActionMenu";
import { useIconPicker } from "../components/IconPicker";
import {
  ChevronIcon,
  HandoffIcon,
  MoreIcon,
  PlusIcon,
  ProjectsIcon,
  SessionsIcon,
  SettingsIcon,
  SkillsIcon,
} from "../components/icons";
import { contextMenu } from "../components/native";
import { ProjectIcon } from "../components/ProjectIcon";
import { ResizeHandle } from "../components/ResizeHandle";
import { SelectionGlide } from "../components/SelectionGlide";
import { useStoredSize } from "../components/sizes";
import { ariaShortcut, modifier } from "../data/platform";
import { useProjects, useSkillStats } from "../data/queries";
import { ABOUT_ME } from "../sheets/BulkBar";
import { NEW_PROJECT, type ProjectTab, type Sheet, useAppState } from "../state/app-state";
import { useProjectFavorites } from "../state/project-favorites";
import { PROJECT_VIEWS, projectMenu } from "./projectMenu";
import styles from "./Sidebar.module.css";
import { SidebarStatus, SidebarTools } from "./TopBar";

const MIN = 180;
const MAX = 380;

/**
 * The sidebar (redesign 2026-12-18), replacing the rail and the space: All projects and the
 * places at the top, every project with its icon, and Settings at the foot. A project's icon
 * opens the icon picker; its name opens the project. Resizable from its right edge.
 */
export function Sidebar({ activeTab }: { activeTab?: ProjectTab | null }) {
  const [state, dispatch] = useAppState();

  const [collapsed, collapse] = useState(false);
  const [favoritesClosed, foldFavorites] = useState(false);
  const { ids, toggle } = useProjectFavorites();
  const skills = useSkillStats().data?.installed;

  const projects = useProjects().data ?? [];
  const icons = useIconPicker();
  const favorites = projects.filter((p) => ids.includes(p.id));
  const [width, setWidth, resetWidth] = useStoredSize("sidebar", { min: MIN, max: MAX });
  const writing = state.editing === "new";
  const here = (sheet: Sheet | null, target?: string) =>
    !writing &&
    state.sheet === sheet &&
    (target === undefined || state.sheetTarget === target) &&
    (sheet !== "projects" || target !== undefined || !state.sheetTarget)
      ? "page"
      : undefined;

  const shortcut = (p: ProjectSummary) => (
    <Shortcut
      key={p.id}
      project={p}
      current={here("projects", p.id)}
      activeTab={activeTab}
      favorite={ids.includes(p.id)}
      onFavorite={() => toggle(p.id)}
      pick={(el) => icons.open(p, el)}
    />
  );
  const place = (
    sheet: Sheet | null,
    label: string,
    icon: ReactNode,
    count?: number,
    keys?: string,
  ) => (
    <button
      type="button"
      className={styles.row}
      aria-current={here(sheet)}
      aria-label={keys ? label : undefined}
      aria-keyshortcuts={keys ? ariaShortcut(keys === "," ? "Comma" : keys) : undefined}
      onClick={() =>
        dispatch(sheet === null ? { type: "closeSheet" } : { type: "openSheet", sheet })
      }
    >
      {icon}
      <span className={styles.label}>{label}</span>
      {count !== undefined && <span className={styles.count}>{count.toLocaleString()}</span>}
      {keys && (
        <kbd data-shortcut="" className={styles.count}>
          {modifier} {keys}
        </kbd>
      )}
    </button>
  );

  return (
    <nav className={styles.side} aria-label="Main" style={width ? { width } : undefined}>
      <SidebarTools />
      <div className={styles.scroll}>
        {place(null, "All projects", <ProjectsIcon />)}

        {place("sessions", "Sessions", <SessionsIcon />)}
        {place("handoffs", "Handoffs", <HandoffIcon />)}
        {place("skills", "Skills", <SkillsIcon />, skills)}

        {!!favorites.length && (
          <>
            <div className={styles.group}>
              <button
                type="button"
                className={styles.disclose}
                aria-expanded={!favoritesClosed}
                onClick={() => foldFavorites(!favoritesClosed)}
              >
                Favorites <ChevronIcon />
              </button>
            </div>
            {!favoritesClosed && favorites.map(shortcut)}
          </>
        )}
        <div className={styles.group}>
          <button
            type="button"
            className={styles.disclose}
            aria-expanded={!collapsed}
            onClick={() => collapse(!collapsed)}
          >
            Projects <ChevronIcon />
          </button>
          <button
            type="button"
            className={styles.add}
            aria-label="Add a project"
            title="Add a project"
            onClick={() => dispatch({ type: "openSheet", sheet: "projects", target: NEW_PROJECT })}
          >
            <PlusIcon />
          </button>
        </div>
        {!collapsed && projects.filter((p) => !ids.includes(p.id)).map(shortcut)}
        <div className={styles.group}>Personal</div>
        <button
          type="button"
          className={styles.row}
          aria-current={here("projects", ABOUT_ME)}
          onClick={() => dispatch({ type: "openSheet", sheet: "projects", target: ABOUT_ME })}
        >
          <ProjectIcon project={null} />
          You &amp; General
        </button>
        <SelectionGlide shape="row" />
      </div>
      <div className={styles.foot}>
        <SidebarStatus />
        {place("settings", "Settings", <SettingsIcon />, undefined, ",")}
      </div>

      <ResizeHandle
        edge="right"
        label="Resize the sidebar"
        className={styles.edge}
        x={{
          measure: () => width ?? 240,
          min: MIN,
          max: () => MAX,
          grow: 1,
          onChange: setWidth,
        }}
        onReset={resetWidth}
      />
      {icons.picker}
    </nav>
  );
}

function Shortcut({
  project,
  current,
  favorite,
  onFavorite,
  activeTab,
  pick,
}: {
  project: ProjectSummary;
  current?: "page";
  favorite: boolean;
  onFavorite: () => void;
  activeTab?: ProjectTab | null;
  pick: (el: HTMLElement) => void;
}) {
  const [, dispatch] = useAppState();
  const [expanded, reveal] = useState<boolean>();
  const shown = expanded ?? !!current;
  const menu = useRef<HTMLButtonElement>(null);
  const icon = useRef<HTMLButtonElement>(null);
  const open = (projectTab?: ProjectTab) =>
    dispatch({ type: "openSheet", sheet: "projects", target: project.id, projectTab });
  const entries = projectMenu(project, {
    favorite,
    open,
    onFavorite,
    onIcon: () => {
      if (icon.current) pick(icon.current);
    },
  });
  return (
    <>
      <div
        className={styles.project}
        data-current={
          current && (!shown || activeTab === "settings" || !activeTab) ? "" : undefined
        }
      >
        <button
          ref={icon}
          type="button"
          className={styles.iconButton}
          aria-label={`Change the icon of ${project.name}`}
          title="Change icon"
          onClick={(e) => pick(e.currentTarget)}
        >
          <ProjectIcon project={project} />
        </button>
        <button
          type="button"
          className={styles.projectName}
          aria-current={shown && activeTab && activeTab !== "settings" ? undefined : current}
          title={project.name}
          onClick={() => open()}
          onContextMenu={(e) => {
            e.preventDefault();
            menu.current?.click();
          }}
          {...contextMenu(() => entries)}
          onKeyDown={(e) => {
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              menu.current?.click();
            }
          }}
        >
          <span className={styles.label}>{project.name}</span>
          <span className={styles.count}>{(project.memoryCount ?? 0).toLocaleString()}</span>
        </button>
        <ActionMenu
          name={`Actions for ${project.name}`}
          align="start"
          triggerRef={menu}
          className={styles.more}
          icon={<MoreIcon />}
          entries={entries}
        />
        <button
          type="button"
          aria-expanded={shown}
          className={styles.disclose}
          title={shown ? "Collapse project" : "Expand project"}
          aria-label={`Show views for ${project.name}`}
          onClick={() => reveal(!shown)}
        >
          <ChevronIcon />
        </button>
      </div>
      {shown && (
        <div data-arrive="links" className={styles.links}>
          {PROJECT_VIEWS.map(([tab, label, Glyph]) => (
            <button
              key={tab}
              type="button"
              className={styles.row}
              aria-label={`Go to ${label} in ${project.name}`}
              aria-current={current && activeTab === tab ? "page" : undefined}
              onClick={() => open(tab)}
            >
              <Glyph />
              <span className={styles.label}>{label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
