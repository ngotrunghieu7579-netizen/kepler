// Turns what the palette knows (search hits, projects, sessions, commands, settings) into the
// groups it shows. No React here: the order, the cap and the matching are tested on their own.
import type { ProjectSummary, SearchHit, Session } from "@kepler/backend/protocol";
import { FAILED } from "../panel/labels";
import type { Command } from "./commands";

export type PaletteGroup =
  | "Memories"
  | "Projects"
  | "Sessions"
  | "Documents"
  | "Commands"
  | "Settings";

/** The order the groups appear in. */
export const GROUP_ORDER: readonly PaletteGroup[] = [
  "Memories",
  "Projects",
  "Sessions",
  "Documents",
  "Commands",
  "Settings",
];

export const GROUP_LIMIT = 5;

/** A Settings section the palette can open. `section` is the id the Settings sheet addresses. */
export interface SettingEntry {
  section: string;
  title: string;
  /** The heading the Settings index files it under. */
  group: "General" | "Agents" | "Your data" | "Memento" | "Setup" | "App";
  /** A shorter name for the index, where the group heading already says part of it. */
  short?: string;
}

/** What Enter does with a result. */
export type PaletteTarget =
  | { type: "memory"; id: string }
  | { type: "project"; id: string }
  | { type: "session"; id: string }
  | { type: "document"; projectId: string; path: string }
  | { type: "setting"; section: string }
  | { type: "command"; command: Command };

export interface PaletteItem {
  /** Unique across the whole list. */
  key: string;
  group: PaletteGroup;
  title: string;
  /** A quiet second line: the project, the date, the count. */
  detail?: string;
  /**
   * Whose planet the detail names, so the row can show its colour: a project's id, or "sun" for a
   * memory that belongs to no project (About me). Absent where no planet applies.
   */
  planet?: string;
  target: PaletteTarget;
}

export interface PaletteResults {
  group: PaletteGroup;
  items: PaletteItem[];
}

/** What the palette's tabs narrow the search to. "All" is every group. */
export type PaletteScope = "All" | Exclude<PaletteGroup, "Commands">;

export const SCOPES: readonly PaletteScope[] = [
  "All",
  "Memories",
  "Projects",
  "Sessions",
  "Documents",
  "Settings",
];

/** How many rows one group shows when the tabs narrow the search to it. */
export const SCOPED_LIMIT = 12;

export interface GroupInput {
  hits: SearchHit[];
  projects: ProjectSummary[];
  sessions: Session[];
  commands: Command[];
  settings: SettingEntry[];
  query: string;
  /** Defaults to "All". */
  scope?: PaletteScope;
}

/** Lower case, no accents: "Théme" finds "theme", and Vietnamese "đ" finds "d". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
}

/**
 * Every word of the query appears in the text, in any order. An empty query matches nothing here,
 * unless `all` says an empty query lists everything (a tab narrowed to projects, sessions or
 * settings lists them before anything is typed).
 */
function matches(text: string, words: string[], all = false): boolean {
  if (words.length === 0) return all;
  const folded = fold(text);
  return words.every((word) => folded.includes(word));
}

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function when(iso: string): string | undefined {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : day.format(date);
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/**
 * The palette's groups, in the fixed order, at most GROUP_LIMIT each, empty groups dropped.
 * Search hits arrive ranked and stay in that order; projects, sessions, commands and settings
 * are matched here against their titles. With nothing typed only the commands show, so the
 * palette opens as a short launcher. A `scope` other than "All" keeps one group, shows more of
 * it, and lists projects, sessions or settings before anything is typed.
 */
export function groupResults({
  hits,
  projects,
  sessions,
  commands,
  settings,
  query,
  scope = "All",
}: GroupInput): PaletteResults[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const typed = words.length > 0;
  const scoped = scope !== "All";

  const memories: PaletteItem[] = hits
    .filter((hit) => hit.type === "memory")
    .map((hit) => ({
      key: `memory:${hit.id}`,
      group: "Memories",
      title: hit.title,
      detail: `${hit.failedApproach ? `${FAILED} · ` : ""}${hit.project?.name ?? "About me"}`,
      planet: hit.project?.id ?? "sun",
      target: { type: "memory", id: hit.id },
    }));

  const projectItems: PaletteItem[] = projects
    .filter((project) => matches(project.name, words, scoped))
    .map((project) => ({
      key: `project:${project.id}`,
      group: "Projects",
      title: project.name,
      detail: plural(project.memoryCount, "memory", "memories"),
      planet: project.id,
      target: { type: "project", id: project.id },
    }));

  const sessionItems = new Map<string, PaletteItem>();
  for (const session of sessions) {
    if (!matches(session.title, words, scoped)) continue;
    sessionItems.set(session.id, {
      key: `session:${session.id}`,
      group: "Sessions",
      title: session.title,
      detail: when(session.startedAt),
      target: { type: "session", id: session.id },
    });
  }
  // A summary found by meaning comes back from search as its session.
  for (const hit of hits) {
    if (hit.type !== "session" || sessionItems.has(hit.id)) continue;
    sessionItems.set(hit.id, {
      key: `session:${hit.id}`,
      group: "Sessions",
      title: hit.title,
      detail: when(hit.updatedAt),
      target: { type: "session", id: hit.id },
    });
  }

  const documentItems: PaletteItem[] = hits.flatMap((hit) =>
    hit.type === "document" && hit.project && hit.path
      ? [
          {
            key: `document:${hit.id}`,
            group: "Documents" as const,
            title: hit.title,
            detail: `${hit.project.name}, ${hit.path}`,
            planet: hit.project.id,
            target: { type: "document" as const, projectId: hit.project.id, path: hit.path },
          },
        ]
      : [],
  );

  const commandItems: PaletteItem[] = commands
    .filter((command) => !typed || matches(`${command.title} ${command.keywords ?? ""}`, words))
    .map((command) => ({
      key: `command:${command.id}`,
      group: "Commands",
      title: command.title,
      target: { type: "command", command },
    }));

  const settingItems: PaletteItem[] = settings
    // A page may also have a shorter index name (`short`): both names find it.
    .filter(
      (setting) =>
        matches(setting.title, words, scoped) ||
        (setting.short !== undefined && matches(setting.short, words, scoped)),
    )
    .map((setting) => ({
      key: `setting:${setting.section}`,
      group: "Settings",
      title: setting.title,
      target: { type: "setting", section: setting.section },
    }));

  const byGroup: Record<PaletteGroup, PaletteItem[]> = {
    Memories: memories,
    Projects: projectItems,
    Sessions: [...sessionItems.values()],
    Documents: documentItems,
    Commands: commandItems,
    Settings: settingItems,
  };
  return GROUP_ORDER.filter((group) => !scoped || group === scope)
    .map((group) => ({
      group,
      items: byGroup[group].slice(0, scoped ? SCOPED_LIMIT : GROUP_LIMIT),
    }))
    .filter((result) => result.items.length > 0);
}

/** A title cut around the first place a word of the query appears in it, for the match mark. */
export interface Highlighted {
  before: string;
  match: string;
  after: string;
}

/**
 * Finds the longest word of the query in `text`, ignoring case and accents the way the search
 * does, so "ca phe" marks "Cà phê". Folding can change a letter's length, so each letter is
 * folded on its own and the mark is cut from the original text.
 */
export function highlight(text: string, query: string): Highlighted | null {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const letters = Array.from(text);
  let folded = "";
  const startOf: number[] = []; // folded index → index into letters
  letters.forEach((letter, i) => {
    for (const _ of fold(letter)) startOf.push(i);
    folded += fold(letter);
  });
  for (const word of [...words].sort((a, b) => b.length - a.length)) {
    const at = folded.indexOf(word);
    if (at < 0) continue;
    const from = startOf[at] ?? 0;
    const to = (startOf[at + word.length - 1] ?? letters.length - 1) + 1;
    return {
      before: letters.slice(0, from).join(""),
      match: letters.slice(from, to).join(""),
      after: letters.slice(to).join(""),
    };
  }
  return null;
}
