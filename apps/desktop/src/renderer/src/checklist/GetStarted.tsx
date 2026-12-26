// The Get started card: five first things to do, ticked from what really happens. It shows at the
// bottom right of All projects once first-run setup has ended (onboarding.setupFinishedAt), until it
// is dismissed or everything is done (then it says so and goes by itself a few seconds later).
//
// Each tick is kept in config.json once seen (onboarding.checklistTicks), so it stays even if what
// made it goes (an app disconnected, the palette closed). What ticks each item:
//   connect  any agent's connection is "connected"
//   session  a session in any AI app (any client) started after setup ended
//   memory   any memory at all (a session summary counts: it is a memory Kepler keeps for you)
//   search   the palette was opened
//   planet   a project was opened
//
// It belongs to All projects: it hides (but keeps watching) during setup and the tour, under a
// page or the palette, and while the reading panel is open.
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { GlassPanel } from "../components/GlassPanel";
import { ChevronIcon, ClearIcon } from "../components/icons";
import { CONNECT_CLIENTS } from "../data/agents";
import { clientStatus, useConnect } from "../data/connect";
import { updateOnboarding, useOnboarding } from "../data/onboarding";
import { useDockCounts, useSessions } from "../data/queries";
import { useUndo } from "../data/undo";
import { useReducedMotion } from "../space/motion";
import { NEW_PROJECT, panelOpen, spaceDimmed, tourOpen, useAppState } from "../state/app-state";
import { CHECKLIST_COPY, CHECKLIST_ITEMS, type ChecklistItemId } from "./checklist-copy";
import styles from "./GetStarted.module.css";

/** How long "All done" stays before the card goes (ms). */
export const ALL_DONE_MS = 4000;
/** The card's fade out, before it is gone (ms): the --dur-fast token. */
const LEAVE_MS = 160;

/** Every item is ticked in what config.json keeps. */
export function checklistAllDone(ticks: readonly string[] | undefined): boolean {
  return CHECKLIST_ITEMS.every((item) => ticks?.includes(item.id));
}

/** The card, while setup has ended and it isn't dismissed. Mounted once, in Shell. */
export function GetStarted() {
  const { loaded, value } = useOnboarding();
  if (!loaded || !value.setupFinishedAt || value.checklistDismissed) return null;
  return <Checklist since={value.setupFinishedAt} stored={value.checklistTicks} />;
}

/** The items ticked by what is true now (not yet stored). */
function useLiveTicks(since: string): Set<ChecklistItemId> {
  const [state] = useAppState();
  const { status } = useConnect();
  const counts = useDockCounts();
  // The newest session of any app since setup ended (the list is newest first).
  const sessions = useSessions({ since, limit: 1 });
  const live = new Set<ChecklistItemId>();
  if (status && CONNECT_CLIENTS.some((c) => clientStatus(status, c).state === "connected"))
    live.add("connect");
  const after = Date.parse(since);
  if (sessions.data?.some((s) => Date.parse(s.startedAt) > after)) live.add("session");
  if ((counts.memories ?? 0) > 0) live.add("memory");
  if (state.paletteOpen) live.add("search");
  if (
    state.focus.kind === "planet" ||
    (state.sheet === "projects" && !!state.sheetTarget && state.sheetTarget !== NEW_PROJECT)
  )
    live.add("planet");
  return live;
}

function Checklist({ since, stored }: { since: string; stored: string[] | undefined }) {
  const [state, dispatch] = useAppState();
  const reduced = useReducedMotion();
  const live = useLiveTicks(since);
  const done = new Set<string>([...(stored ?? []), ...live]);
  const doneKey = CHECKLIST_ITEMS.filter((item) => done.has(item.id))
    .map((item) => item.id)
    .join(" ");

  // A tick seen for the first time is kept.
  const fresh = [...live].filter((id) => !stored?.includes(id));
  const freshKey = fresh.sort().join(" ");
  useEffect(() => {
    if (freshKey) updateOnboarding({ checklistTicks: freshKey.split(" ") });
  }, [freshKey]);

  // The home view only: the whole system, nothing over it, no panel or planet list on the right.
  const visible =
    !spaceDimmed(state) && !tourOpen(state) && state.focus.kind === "system" && !panelOpen(state);

  // What the card shows catches up only while it is seen, so a tick earned behind the palette or
  // in a planet's view draws itself when the card is back.
  const [shownKey, setShownKey] = useState(doneKey);
  useEffect(() => {
    if (visible) setShownKey(doneKey);
  }, [visible, doneKey]);
  const shown = new Set(shownKey.split(" ").filter(Boolean));
  const n = CHECKLIST_ITEMS.filter((item) => shown.has(item.id)).length;
  const all = n === CHECKLIST_ITEMS.length;

  const section = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** Gone for good; focus inside it goes to the title bar's search, never to the page. */
  const finish = useCallback(() => {
    if (section.current?.contains(section.current.ownerDocument.activeElement))
      dispatch({ type: "focusSearch" });
    updateOnboarding({ checklistDismissed: true });
  }, [dispatch]);
  const leave = useCallback(() => {
    if (reduced) finish();
    else setLeaving(true);
  }, [reduced, finish]);
  // Dismissed by the person (not the all-done leave): the toast says so, with Undo.
  const { push } = useUndo();
  const dismiss = () => {
    push({
      label: CHECKLIST_COPY.dismissed,
      undo: async () => updateOnboarding({ checklistDismissed: false }),
    });
    leave();
  };
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(finish, LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving, finish]);

  // Everything done and seen: it says so, then goes by itself.
  useEffect(() => {
    if (!all || !visible) return;
    const t = setTimeout(leave, ALL_DONE_MS);
    return () => clearTimeout(t);
  }, [all, visible, leave]);

  const listId = useId();
  const titleId = useId();

  return (
    <GlassPanel name="memento-start" open={visible && !leaving}>
      <section
        ref={section}
        className={styles.card}
        aria-labelledby={titleId}
        aria-hidden={visible ? undefined : true}
        inert={!visible}
        data-hidden={visible ? undefined : ""}
        data-collapsed={collapsed ? "" : undefined}
        data-leave={leaving ? "" : undefined}
        data-get-started=""
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {all ? CHECKLIST_COPY.allDone : CHECKLIST_COPY.title}
          </h2>
          <span className={styles.pill} role="status">
            {CHECKLIST_COPY.count(n, CHECKLIST_ITEMS.length)}
          </span>
          <button
            type="button"
            className={`${controls.icon} ${styles.chevron}`}
            aria-label={collapsed ? CHECKLIST_COPY.show : CHECKLIST_COPY.hide}
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={() => setCollapsed((c) => !c)}
          >
            <ChevronIcon />
          </button>
          <button
            type="button"
            className={controls.icon}
            aria-label={CHECKLIST_COPY.dismiss}
            onClick={dismiss}
          >
            <ClearIcon />
          </button>
        </header>
        <div className={styles.meter} aria-hidden="true">
          <i style={{ "--done": n / CHECKLIST_ITEMS.length } as CSSProperties} />
        </div>
        <div id={listId} className={styles.items} inert={collapsed}>
          <div>
            {all && <p className={styles.allDone}>{CHECKLIST_COPY.allDoneLine}</p>}
            <ul className={styles.list}>
              {CHECKLIST_ITEMS.map((item) => {
                const ticked = shown.has(item.id);
                return (
                  <li key={item.id} className={styles.item} data-done={ticked ? "" : undefined}>
                    <span className={styles.mark} aria-hidden="true">
                      <svg viewBox="0 0 16 16" focusable="false" aria-hidden="true">
                        <path d="M3.5 8.5l3 3 6-7" />
                      </svg>
                    </span>
                    {ticked && <span className={controls.hidden}>{CHECKLIST_COPY.done} </span>}
                    <span>{withKey(item.text)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>
    </GlassPanel>
  );
}

/** "Ctrl K" in an item's line, drawn as a key cap. */
function withKey(text: string): ReactNode {
  const at = text.indexOf(CHECKLIST_COPY.key);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <kbd data-shortcut="" className={styles.key}>
        {CHECKLIST_COPY.key}
      </kbd>
      {text.slice(at + CHECKLIST_COPY.key.length)}
    </>
  );
}
