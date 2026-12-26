import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { ClearIcon, SearchIcon } from "../components/icons";
import { PaneSplitter } from "../components/ResizeHandle";
import { documentOf } from "../components/realm";
import { SearchInput } from "../components/SearchInput";
import { SelectionGlide } from "../components/SelectionGlide";
import { SectionIcon } from "../components/section-icons";
import { useElementWidth, useStoredSize } from "../components/sizes";
import { SETTINGS } from "../palette/commands";
import { useAppState } from "../state/app-state";
import { Permissions } from "./handoffs/Permissions";
import styles from "./SettingsSheet.module.css";
import { SheetFrame } from "./SheetFrame";
import { AboutSection } from "./settings/AboutSection";
import { AgentsSection } from "./settings/AgentsSection";
import { AiSection } from "./settings/AiSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { BackgroundWorkSection } from "./settings/BackgroundWorkSection";
import { BackupSection } from "./settings/BackupSection";
import { DataFolderSection } from "./settings/DataFolderSection";
import { DesktopInstructionsSection } from "./settings/DesktopInstructionsSection";

import { IgnoredFoldersSection } from "./settings/IgnoredFoldersSection";
import { ImportSection } from "./settings/ImportSection";
import { OutboundSection } from "./settings/OutboundSection";
import { sectionDomId } from "./settings/Section";
import { SummariesSection } from "./settings/SummariesSection";
import { UpdatesSection } from "./settings/UpdatesSection";

/** The index's headings, in order. */
const GROUPS = [...new Set(SETTINGS.map((s) => s.group))];

/** Each section's page. */
const PAGES: Record<string, () => ReactNode> = {
  ai: () => <AiSection />,
  summaries: () => <SummariesSection />,
  "background-work": () => <BackgroundWorkSection />,
  agents: () => <AgentsSection />,
  "handoff-access": () => <Permissions />,
  "desktop-instructions": () => <DesktopInstructionsSection />,
  "ignored-folders": () => <IgnoredFoldersSection />,
  import: () => <ImportSection />,
  "data-folder": () => <DataFolderSection />,
  backup: () => <BackupSection />,
  outbound: () => <OutboundSection />,
  appearance: () => <AppearanceSection />,
  updates: () => <UpdatesSection />,
  about: () => <AboutSection />,
};
const FIRST = SETTINGS[0]?.section ?? "agents";
const pageFor = (id: string | undefined) => (id && id in PAGES ? id : FIRST);

/** A group's heading id: lower case, no spaces, so aria-labelledby can name it. */
const groupId = (group: string) =>
  `settings-group-${group.trim().toLowerCase().replace(/\s+/g, "-")}`;

/**
 * The index is one Tab stop (the current page's button); the arrow keys move between its buttons,
 * and Home and End go to the first and last.
 */
function moveInIndex(event: KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const entries = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
  const at = entries.indexOf(event.target as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const last = entries.length - 1;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? last
        : Math.min(last, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)));
  entries[next]?.focus();
}

/** Puts focus on a page's heading, so a keyboard or screen-reader user hears where they landed. */
function focusHeading(id: string, page: Document) {
  page.getElementById(`${sectionDomId(id)}-title`)?.focus({ preventScroll: true });
}

// Search by the controls and agents inside each section as well as the title.
const keywords: Record<string, string> = {
  agents: "Claude, Codex, Gemini, Antigravity, Cursor, Copilot, Zed, connections and topic names",
  "handoff-access": "MCP access, GitHub and claim recovery",
  ai: "Provider model API key Claude Code Anthropic OpenAI Google Haiku Sonnet Luna Gemini test daily limit conflicts sorting",
  summaries: "Summarize all sessions coverage Claude Code location",
  "background-work": "Job queue and failed summaries",
  "desktop-instructions": "Copy preferences for Claude Desktop",
  "ignored-folders": "Review excluded project folders",
  import: "Scan and summarize previous sessions",
  "data-folder": "Open local storage",
  backup: "Schedule, restore and export",
  outbound: "Network activity and privacy",
  appearance: "Theme light dark system interface size zoom scale pointer cursor",
  updates: "Releases and usage reporting",
  about: "Version, diagnostics, tour and credits",
};

export function SettingsSheet() {
  const [{ sheetTarget, sheetSeq }, dispatch] = useAppState();
  const [current, setCurrent] = useState(() => pageFor(sheetTarget));
  const [query, search] = useState("");
  const index = useRef<HTMLElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const [container, attach] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(container) ?? 904;
  const max = Math.min(320, width - 440);
  const [stored, resize, reset] = useStoredSize("settings.index", { min: 180, max });
  const sidebarWidth = stored ?? Math.min(238, Math.max(180, Math.round(width * 0.27)));
  const matches = SETTINGS.filter((s) =>
    [s.group, s.title, keywords[s.section]]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const tabStop = matches.some((s) => s.section === current) ? current : matches[0]?.section;
  // Zoom can turn the vertical list into a horizontal strip.
  useEffect(() => {
    if (width > 0)
      index.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [width]);
  function goTo(id: string) {
    search("");
    setCurrent(id);
    (documentOf(index.current).defaultView ?? window).requestAnimationFrame(() => {
      index.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      focusHeading(id, documentOf(index.current));
    });
  }
  // Keep explicit links from the palette, including repeated visits to the same page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheetSeq identifies a new navigation.
  useEffect(() => {
    if (sheetTarget) goTo(pageFor(sheetTarget));
  }, [sheetTarget, sheetSeq]);
  return (
    <SheetFrame title="Settings" bare>
      <div
        ref={attach}
        className={styles.container}
        style={{ "--pane-width": `${sidebarWidth}px` } as CSSProperties}
      >
        <div className={styles.side} ref={side}>
          <header className={styles.header}>
            <button
              type="button"
              className={styles.close}
              aria-label="Close Settings"
              title="Close Settings (Esc)"
              onClick={() => dispatch({ type: "closeSheet" })}
            >
              <ClearIcon />
            </button>
            <h1>Settings</h1>
          </header>
          <label className={styles.search}>
            <SearchIcon />
            <SearchInput
              arrows
              layout="group"
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={query}
              onValue={search}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  search("");
                }
                if (e.key === "Enter" && matches[0]) {
                  e.preventDefault();
                  goTo(matches[0].section);
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  index.current?.querySelector("button")?.focus();
                }
              }}
            />
          </label>
          <nav
            ref={index}
            className={styles.index}
            aria-label="Settings sections"
            onKeyDown={moveInIndex}
          >
            {!matches.length && (
              <p role="status" className={styles.noMatch}>
                No matching settings
              </p>
            )}
            {GROUPS.map((group) => {
              const items = matches.filter((s) => s.group === group);
              if (!items.length) return null;
              return (
                <div key={group}>
                  <h3 className={styles.groupHeading} id={groupId(group)}>
                    {group}
                  </h3>
                  <ul aria-labelledby={groupId(group)}>
                    {items.map((s) => (
                      <li key={s.section}>
                        <button
                          type="button"
                          className={styles.entry}
                          aria-current={current === s.section ? "page" : undefined}
                          tabIndex={tabStop === s.section ? 0 : -1}
                          onClick={() => goTo(s.section)}
                        >
                          <SectionIcon section={s.section} />
                          {s.short ?? s.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            <SelectionGlide shape="setting" />
          </nav>
        </div>
        {width > 670 && (
          <PaneSplitter
            label="Resize the Settings index"
            pane={side}
            width={sidebarWidth}
            min={180}
            max={max}
            onChange={resize}
            onReset={reset}
          />
        )}
        <div key={current} data-arrive="page" className={styles.body}>
          <div className={styles.page}>{PAGES[current]?.()}</div>
        </div>
      </div>
    </SheetFrame>
  );
}
