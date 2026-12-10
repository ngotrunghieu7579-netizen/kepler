// The session-start briefing (spec §6.2). Database reads only: this runs on the hook's fast path,
// so it must not import ops/, zod, the MCP SDK or the embedding model (blueprint §4).
import {
  activeProjectNames,
  briefedWithPinned,
  hasAnyMemory,
  liveDocPaths,
  pinnedMemories,
  projectDecisions,
  recentSummarizedSessions,
} from "../db/briefing-rows.js";
import type { Store } from "../db/open.js";
import { getProjectRow } from "../db/project-rows.js";
import type { Memory } from "../types.js";
import { SAVE_GUIDANCE } from "./guidance.js";

const MAX_CHARS = 8_000;
const MAX_INTRO = 600;
const MAX_TITLE = 200;
const MAX_LINE = 240;
const ABOUT_LIMIT = 15;
const PROJECT_PINNED_LIMIT = 10;
const DECISION_LIMIT = 5;
const DOC_LIMIT = 30;
const SESSION_LIMIT = 5;
const SUMMARY_LINES = 3;
const MORE_LINE = "- … more: use memory_search";
const TOOLS_REMINDER =
  "Use memory_search to look things up, memory_get and session_get to read one in full, and memory_save to keep what matters.";

export interface BriefingOptions {
  /** Brief this project too. An archived or unknown project is left out. */
  projectId?: string | null;
  /** The project was guessed from the working folder, not linked. */
  guessed?: boolean;
  /** Claude Code's own session id, so session_get and links can refer to it. */
  sessionId?: string | null;
  /** The working folder, named in the question asked about a guessed project. */
  folder?: string | null;
}

const NO_GENERAL_PROJECTS_LIMIT = 10;

/** One list of lines. Each item is one or more lines; trimming removes whole items from the end. */
interface Block {
  heading?: string;
  items: string[][];
  trimmed: boolean;
}

interface Section {
  heading: string;
  intro?: string;
  /** Show the heading even when every list is empty (the project section). */
  always?: boolean;
  blocks: Block[];
}

const isEmpty = (s: Section): boolean =>
  !s.always && !s.intro && s.blocks.every((b) => b.items.length === 0 && !b.trimmed);

/** Cuts text to max characters, ending in an ellipsis when it was cut. */
const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const firstLine = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "") ?? "";
const memoryItem = (m: Memory): string[] => [
  `- ${clip(m.title, MAX_TITLE)} (id ${m.id}): ${clip(firstLine(m.body), MAX_LINE)}`,
];

function renderSection(s: Section): string[] {
  const out = [`## ${s.heading}`, ""];
  if (s.intro) out.push(s.intro, "");
  for (const b of s.blocks) {
    if (b.items.length === 0 && !b.trimmed) continue;
    if (b.heading) out.push(b.heading);
    for (const item of b.items) out.push(...item);
    if (b.trimmed) out.push(MORE_LINE);
    out.push("");
  }
  return out;
}

const USING_KEPLER = ["## Using Kepler", "", SAVE_GUIDANCE, "", TOOLS_REMINDER].join("\n");

/** The part before "## Using Kepler". `preamble` lines are never trimmed. */
function renderHead(sections: Section[], preamble: string[]): string {
  const lines = ["# Kepler briefing", ""];
  for (const line of preamble) lines.push(line, "");
  for (const s of sections) {
    if (isEmpty(s)) continue;
    lines.push(...renderSection(s));
  }
  return lines.join("\n");
}

/** Removes the last item of the longest list (the later one on a tie) until the text fits. */
function trimToFit(sections: Section[], preamble: string[]): string {
  const blocks = sections.flatMap((s) => s.blocks);
  const fits = (head: string) => head.length + USING_KEPLER.length <= MAX_CHARS;
  let head = renderHead(sections, preamble);
  while (!fits(head)) {
    let target: Block | undefined;
    for (const b of blocks) {
      if (b.items.length > 0 && (!target || b.items.length >= target.items.length)) target = b;
    }
    if (!target) break;
    target.items.pop();
    target.trimmed = true;
    head = renderHead(sections, preamble);
  }
  // Last guarantee: anything still over the cap (an enormous line) is cut, never the guidance.
  if (!fits(head)) head = `${head.slice(0, MAX_CHARS - USING_KEPLER.length - 1)}\n`;
  return head + USING_KEPLER;
}

export function buildBriefing(
  store: Store,
  { projectId = null, guessed = false, sessionId = null, folder = null }: BriefingOptions = {},
): string {
  const { db } = store;
  const project = projectId ? getProjectRow(db, projectId) : undefined;
  const activeProject = project && !project.archived ? project : undefined;

  const about: Block = {
    items: pinnedMemories(db, null, ABOUT_LIMIT).map(memoryItem),
    trimmed: false,
  };

  const preamble: string[] = [];
  if (sessionId) preamble.push(`This session: id ${sessionId}`);
  if (activeProject && guessed) {
    preamble.push(
      `Ask the user once whether ${folder ?? "this folder"} belongs to ${clip(activeProject.name, MAX_TITLE)}. Then call \`project_link_path\`, or \`project_create\` and link, or \`project_ignore_path\` if it isn't a project.`,
    );
  }
  if (!hasAnyMemory(db)) {
    preamble.push("Nothing saved in Kepler yet.");
  } else if (about.items.length === 0) {
    const names = activeProjectNames(db, NO_GENERAL_PROJECTS_LIMIT).map((n) => clip(n, MAX_TITLE));
    preamble.push(
      names.length > 0
        ? `No general memory yet. Projects: ${names.join(", ")}.`
        : "No general memory yet.",
    );
  }
  const sections: Section[] = [{ heading: "About you", blocks: [about] }];

  if (activeProject) {
    const pinned = pinnedMemories(db, activeProject.id, PROJECT_PINNED_LIMIT);
    const pinnedIds = new Set(pinned.map((m) => m.id));
    const decisions = projectDecisions(db, activeProject.id, DECISION_LIMIT + PROJECT_PINNED_LIMIT)
      .filter((m) => !pinnedIds.has(m.id))
      .slice(0, DECISION_LIMIT);
    sections.push({
      heading: `Project: ${clip(activeProject.name, MAX_TITLE)}${guessed ? " (probably; not linked yet)" : ""}`,
      always: true,
      intro: clip(activeProject.description.trim(), MAX_INTRO) || undefined,
      blocks: [
        { heading: "Pinned:", items: pinned.map(memoryItem), trimmed: false },
        { heading: "Recent decisions:", items: decisions.map(memoryItem), trimmed: false },
        {
          heading: "Documents:",
          items: liveDocPaths(db, activeProject.id, DOC_LIMIT).map((p) => [`- ${p}`]),
          trimmed: false,
        },
        ...briefedWithPinned(db, activeProject.id, PROJECT_PINNED_LIMIT).map(
          ({ projectName, pinned: briefed }): Block => ({
            heading: `Pinned in ${clip(projectName, MAX_TITLE)}:`,
            items: briefed.map(memoryItem),
            trimmed: false,
          }),
        ),
      ],
    });
  }

  const sessions = recentSummarizedSessions(db, activeProject?.id ?? null, SESSION_LIMIT, folder);
  sections.push({
    heading: "Recent sessions",
    blocks: [
      {
        items: sessions.map(({ session: s, summaryBody }) => [
          `- ${clip(s.title, MAX_TITLE)} (${s.client}, ${s.startedAt.slice(0, 10)}, id ${s.id})`,
          ...summaryBody
            .split(/\r?\n/)
            .filter((l) => l.trim() !== "")
            .slice(0, SUMMARY_LINES)
            .map((l) => `  ${clip(l.trim(), MAX_LINE)}`),
        ]),
        trimmed: false,
      },
    ],
  });

  return trimToFit(sections, preamble);
}
