import type { ProjectRamp, ProjectSummary } from "@kepler/backend/protocol";
import type { ReactElement } from "react";
import { currentPlatform } from "../data/platform";
import { useProjectIconColor } from "../state/project-icon-color";
import { Icon } from "./icons";
import styles from "./ProjectIcon.module.css";
import { PROJECT_OUTLINES } from "./project-outlines";

/**
 * Project icons (redesign, Agreed 2026-12-19): filled glyphs, one colour, chosen by the user like
 * ChatGPT's project icons. Kepler's own drawings on a 24 px grid. The chosen name is kept in the
 * project's `surface` field (the planet texture it named is gone with the galaxy), so no migration
 * is needed; any other value there shows the folder.
 */
export const PROJECT_ICONS = {
  folder: <path d="M2 5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" />,
  code: (
    <path
      fillRule="evenodd"
      d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm5.3 5.3L5.6 12l3.7 3.7 1.4-1.4L8.4 12l2.3-2.3zm5.4 0-1.4 1.4 2.3 2.3-2.3 2.3 1.4 1.4 3.7-3.7z"
    />
  ),
  terminal: (
    <path
      fillRule="evenodd"
      d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2.3 5.3L4.9 9.7 7.2 12l-2.3 2.3 1.4 1.4L10 12zM11 15v2h7v-2z"
    />
  ),
  orbit: (
    <>
      <circle cx="12" cy="12" r="4.5" />
      <path
        fillRule="evenodd"
        d="M12 1.5a10.5 10.5 0 1 1 0 21 10.5 10.5 0 0 1 0-21zm0 2a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z"
      />
      <circle cx="19.5" cy="5" r="2.6" />
    </>
  ),
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  layers: (
    <>
      <path d="M12 2 2 7l10 5 10-5z" />
      <path d="m2 12 2.4-1.2L12 14.6l7.6-3.8L22 12l-10 5z" />
      <path d="m2 17 2.4-1.2L12 19.6l7.6-3.8L22 17l-10 5z" />
    </>
  ),
  book: (
    <path d="M5 2h13a1 1 0 0 1 1 1v15H6.5a1.5 1.5 0 0 0 0 3H19v1H6a3 3 0 0 1-3-3V4a2 2 0 0 1 2-2z" />
  ),
  books: <path d="M3 3h4v18H3zM9 3h4v18H9zM14.5 4.2l3.9-1 4.4 17.4-3.9 1z" />,
  bookmark: <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" />,
  pin: <path d="M9 2h6l-1 6 4 4v2h-5v7l-1 1-1-1v-7H6v-2l4-4z" />,
  star: <path d="m12 2 3 6.6 7.2.8-5.4 4.9 1.5 7.1L12 17.8l-6.3 3.6 1.5-7.1-5.4-4.9L9 8.6z" />,
  heart: <path d="M12 21s-9-5.6-9-12a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 6.4-9 12-9 12z" />,
  user: (
    <>
      <circle cx="12" cy="8" r="4.5" />
      <path d="M3.5 21c0-4.4 3.8-7.5 8.5-7.5s8.5 3.1 8.5 7.5z" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="4" />
      <path d="M1.5 20c0-3.9 3.3-6.5 7.5-6.5s7.5 2.6 7.5 6.5z" />
      <circle cx="17" cy="7" r="3" />
      <path d="M18 12.6c2.7.3 4.5 2.4 4.5 5.4h-4.1a8 8 0 0 0-2.6-5.2z" />
    </>
  ),
  id: (
    <path
      fillRule="evenodd"
      d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm5 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5 16h6c0-1.7-1.3-3-3-3s-3 1.3-3 3zm8-6h6V8.5h-6zm0 3.5h5V12h-5z"
    />
  ),
  building: (
    <path fillRule="evenodd" d="M4 3h10v18H4zm3 3v2h2V6zm0 4v2h2v-2zm0 4v2h2v-2zM15 9h5v12h-5z" />
  ),
  laptop: <path d="M4 5h16v11H4zM1 18h22v1a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1z" />,
  monitor: (
    <path d="M3 3h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 17h6v3h2v1H7v-1h2z" />
  ),
  phone: (
    <path
      fillRule="evenodd"
      d="M9 2h6a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zm1 16v1.5h4V18z"
    />
  ),
  robot: (
    <path
      fillRule="evenodd"
      d="M11 2h2v3h4a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h4zm-2 8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM1 11h2v4H1zm20 0h2v4h-2z"
    />
  ),
  bulb: (
    <path d="M12 2a7 7 0 0 1 4 12.7V17H8v-2.3A7 7 0 0 1 12 2zM9 19h6v1.5a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20.5z" />
  ),
  plug: <path d="M8 2h2v5h4V2h2v5h2v4a6 6 0 0 1-5 5.9V22h-2v-5.1A6 6 0 0 1 6 11V7h2z" />,
  shapes: (
    <>
      <circle cx="8" cy="8" r="6" />
      <rect x="11" y="11" width="11" height="11" rx="2" />
    </>
  ),
  palette: (
    <path
      fillRule="evenodd"
      d="M12 2C6.5 2 2 6.3 2 11.6 2 17 6.5 22 12 22c1.2 0 2-.8 2-1.9 0-.5-.2-1-.5-1.3-.3-.3-.5-.8-.5-1.3 0-1 .9-1.9 2-1.9h2.3C20 15.6 22 13.5 22 11 22 6 17.5 2 12 2zM6.5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm3-4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm5 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm3 4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z"
    />
  ),
  camera: (
    <path
      fillRule="evenodd"
      d="M8 4h8l1.5 2.5H21a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1h3.5zm4 4.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z"
    />
  ),
  eye: (
    <path
      fillRule="evenodd"
      d="M12 4.5c5 0 9 3.5 10.5 7.5C21 16 17 19.5 12 19.5S3 16 1.5 12C3 8 7 4.5 12 4.5zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"
    />
  ),
  play: <path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5z" />,
  music: <path d="M9 3l12-2v14.5a3.5 3.5 0 1 1-2-3.2V5.4L11 6.8v10.7A3.5 3.5 0 1 1 9 14.3z" />,
  gamepad: (
    <path
      fillRule="evenodd"
      d="M7 6h10a5 5 0 0 1 5 5v4.5a3 3 0 0 1-5.4 1.8L15 15H9l-1.6 2.3A3 3 0 0 1 2 15.5V11a5 5 0 0 1 5-5zm0 3v1.5H5.5v2H7V14h2v-1.5h1.5v-2H9V9zm9.5 1a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"
    />
  ),
  chart: <path d="M3 13h4v8H3zM10 8h4v13h-4zM17 3h4v18h-4z" />,
  cal: (
    <path
      fillRule="evenodd"
      d="M7 2h2v2h6V2h2v2h3a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3zM5 9v10h14V9z"
    />
  ),
  clock: (
    <path
      fillRule="evenodd"
      d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm-1 5v6.6l5 2.9 1-1.7-4-2.3V7z"
    />
  ),
  chat: (
    <path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
  ),
  globe: (
    <path
      fillRule="evenodd"
      d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM4.1 11H8c.1-2.6.7-4.9 1.6-6.6A8 8 0 0 0 4.1 11zm5.9 0h4c-.2-3.4-1.2-6-2-6.9-.8.9-1.8 3.5-2 6.9zm6 0h3.9a8 8 0 0 0-5.5-6.6c.9 1.7 1.5 4 1.6 6.6zM4.1 13a8 8 0 0 0 5.5 6.6c-.9-1.7-1.5-4-1.6-6.6zm5.9 0c.2 3.4 1.2 6 2 6.9.8-.9 1.8-3.5 2-6.9zm6 0c-.1 2.6-.7 4.9-1.6 6.6a8 8 0 0 0 5.5-6.6z"
    />
  ),
  plane: (
    <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
  ),
  leaf: <path d="M21 3c0 10-6 17-14 17a6 6 0 0 1-3-.8L3 21l-1-1 1.6-1.6C2 12 8 3 21 3z" />,
  bag: <path d="M5 7h14l1 14H4zM8.5 7a3.5 3.5 0 0 1 7 0h-2a1.5 1.5 0 0 0-3 0z" />,
  flask: <path d="M8 2h8v2h-1v5l6 10.5a1.7 1.7 0 0 1-1.5 2.5h-15A1.7 1.7 0 0 1 3 19.5L9 9V4H8z" />,
  thermo: <path d="M10 4a2 2 0 1 1 4 0v9.5a4.5 4.5 0 1 1-4 0z" />,
  thumb: (
    <path d="M2 10h4v11H2zM8 10l4-8c1.7 0 3 1.3 3 3v3h5a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21H8z" />
  ),
} satisfies Record<string, ReactElement>;

export type ProjectIconName = keyof typeof PROJECT_ICONS;
export const PROJECT_ICON_NAMES = Object.keys(PROJECT_ICONS);
export const DEFAULT_PROJECT_ICON = "folder";

/** The icon a project shows: its chosen one, or the folder. */
export function projectIconName(surface: string | null | undefined): ProjectIconName {
  return surface && Object.hasOwn(PROJECT_ICONS, surface)
    ? (surface as ProjectIconName)
    : DEFAULT_PROJECT_ICON;
}

/** The colour of a project's icon: its ramp's icon tone (tokens.css). */
export const projectIconColor = (ramp: ProjectRamp): string => `var(--ramp-${ramp}-icon)`;

export function Glyph({ name, size = 16 }: { name: string; size?: number }) {
  if (currentPlatform() === "darwin") {
    return <Icon size={size}>{PROJECT_OUTLINES[projectIconName(name)]}</Icon>;
  }
  return (
    <svg
      className={styles.glyph}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {PROJECT_ICONS[projectIconName(name)]}
    </svg>
  );
}

type Size = "sm" | "md" | "lg";
const GLYPH: Record<Size, number> = { sm: 14, md: 14, lg: 20 };

/**
 * A project's icon in its colour: bare in lists (sm), on a tinted tile on cards (md) and in a
 * page header (lg). The General / About me place has no project: a person, in grey.
 */
export function ProjectIcon({
  project,
  size = "sm",
  draftColor,
}: {
  project: Pick<ProjectSummary, "id" | "color" | "surface" | "name"> | null;
  size?: Size;
  draftColor?: boolean;
}) {
  const showColor = useProjectIconColor(project?.id);
  const neutral =
    currentPlatform() === "darwin" && (!(draftColor ?? showColor) || project?.color === "glacier");
  const color = neutral ? "inherit" : project ? projectIconColor(project.color) : "var(--tertiary)";
  return (
    <span
      className={styles.icon}
      data-project-icon={project ? projectIconName(project.surface) : "user"}
      data-color={project?.color}
      data-size={size}
      style={{ color }}
      title={project?.name}
    >
      <Glyph
        name={project ? (project.surface ?? DEFAULT_PROJECT_ICON) : "user"}
        size={GLYPH[size]}
      />
    </span>
  );
}
