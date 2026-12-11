import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { PaneSplitter } from "../components/ResizeHandle";
import { SectionIcon } from "../components/section-icons";
import { useStoredSize } from "../components/sizes";
import { SETTINGS } from "../palette/commands";
import { useAppState } from "../state/app-state";
import styles from "./SettingsSheet.module.css";
import { SheetFrame } from "./SheetFrame";
import { AboutSection } from "./settings/AboutSection";
import { BackgroundWorkSection } from "./settings/BackgroundWorkSection";
import { BackupSection } from "./settings/BackupSection";
import { ClaudeSection } from "./settings/ClaudeSection";
import { DataFolderSection } from "./settings/DataFolderSection";
import { DesktopInstructionsSection } from "./settings/DesktopInstructionsSection";
import { GraphicsSection } from "./settings/GraphicsSection";
import { IgnoredFoldersSection } from "./settings/IgnoredFoldersSection";
import { ImportSection } from "./settings/ImportSection";
import { OutboundSection } from "./settings/OutboundSection";
import { SearchModelSection } from "./settings/SearchModelSection";
import { sectionDomId } from "./settings/Section";
import { SummariesSection } from "./settings/SummariesSection";
import { UpdatesSection } from "./settings/UpdatesSection";

/** The index's headings, in order. */
const GROUPS = [...new Set(SETTINGS.map((s) => s.group))];

/** Each section's page. */
const PAGES: Record<string, () => ReactNode> = {
  graphics: () => <GraphicsSection />,
  summaries: () => <SummariesSection />,
  "background-work": () => <BackgroundWorkSection />,
  "search-model": () => <SearchModelSection />,
  claude: () => <ClaudeSection />,
  "desktop-instructions": () => <DesktopInstructionsSection />,
  "ignored-folders": () => <IgnoredFoldersSection />,
  import: () => <ImportSection />,
  "data-folder": () => <DataFolderSection />,
  backup: () => <BackupSection />,
  outbound: () => <OutboundSection />,
  updates: () => <UpdatesSection />,
  about: () => <AboutSection />,
};
const FIRST = SETTINGS[0]?.section ?? "graphics";
const pageFor = (id: string | undefined) => (id && id in PAGES ? id : FIRST);

/** Puts focus on a page's heading, so a keyboard or screen-reader user hears where they landed. */
function focusHeading(id: string) {
  document.getElementById(`${sectionDomId(id)}-title`)?.focus({ preventScroll: true });
}

/**
 * The Settings sheet: an index on the left, and one section at a time on the right, as its own
 * page (each menu its own page). `sheetTarget` names the page to open at; the
 * palette and the status chip send you to a page the same way.
 */
/** The index's default width, and how far its edge may be dragged. */
const INDEX_WIDTH = 256;
const INDEX_MIN = 180;
const INDEX_MAX = 340;

export function SettingsSheet() {
  const [{ sheetTarget, sheetSeq }] = useAppState();
  const [current, setCurrent] = useState<string>(() => pageFor(sheetTarget));
  const [stored, setIndexWidth, resetIndexWidth] = useStoredSize("settings.index", {
    min: INDEX_MIN,
    max: INDEX_MAX,
  });
  const indexWidth = stored ?? INDEX_WIDTH;
  const index = useRef<HTMLElement>(null);

  const body = useRef<HTMLDivElement>(null);
  const [focusPending, setFocusPending] = useState(false);
  const goTo = useCallback((id: string) => {
    setCurrent(pageFor(id));
    setFocusPending(true);
  }, []);
  // A new page starts at its top, with focus on its heading.
  useEffect(() => {
    body.current?.scrollTo?.({ top: 0 });
    if (!focusPending) return;
    focusHeading(current);
    setFocusPending(false);
  }, [current, focusPending]);

  // SheetFrame focuses the sheet when it opens, after this effect would run: wait a frame so the
  // heading gets focus last. A new target while the sheet is open lands there too, and so does
  // the same one asked for again (`sheetSeq`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheetSeq is the trigger
  useEffect(() => {
    if (!sheetTarget) return;
    const frame = requestAnimationFrame(() => goTo(sheetTarget));
    return () => cancelAnimationFrame(frame);
  }, [sheetTarget, sheetSeq, goTo]);

  return (
    <SheetFrame title="Settings">
      <div className={styles.container}>
        <div
          className={styles.layout}
          style={{ "--pane-width": `${indexWidth}px` } as CSSProperties}
        >
          <PaneSplitter
            pane={index}
            width={indexWidth}
            min={INDEX_MIN}
            max={INDEX_MAX}
            onChange={setIndexWidth}
            onReset={resetIndexWidth}
            label="Resize the Settings index"
            className={styles.splitter}
          />
          <nav ref={index} className={styles.index} aria-label="Settings sections">
            {GROUPS.map((group) => (
              <div key={group}>
                <h3 className={styles.groupHeading} id={`settings-group-${group}`}>
                  {group}
                </h3>
                <ul aria-labelledby={`settings-group-${group}`}>
                  {SETTINGS.filter((s) => s.group === group).map((s) => (
                    <li key={s.section}>
                      <button
                        type="button"
                        className={styles.entry}
                        aria-current={current === s.section ? "page" : undefined}
                        onClick={() => goTo(s.section)}
                      >
                        <SectionIcon section={s.section} />
                        {s.short ?? s.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div ref={body} className={styles.body}>
            <div key={current} className={styles.page}>
              {PAGES[current]?.()}
            </div>
          </div>
        </div>
      </div>
    </SheetFrame>
  );
}
