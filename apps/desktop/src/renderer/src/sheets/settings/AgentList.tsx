// The pieces of Connected agents' list (AgentsSection.tsx puts them together): an agent's mark, the
// buttons beside a line, the ⋯ menu, the popover that says what connecting changes, the success
// banner and the row for the agents that aren't on this PC. Every sentence is in
// data/connect-copy.ts; a failure shows a short reason (connect-notes.ts) beside its mark and keeps
// the sentence for a tooltip and screen readers.
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import controls from "../../components/controls.module.css";
import { ChevronIcon, MoreIcon } from "../../components/icons";
import { Logo } from "../../components/Logo";
import { nativeMenus, openNativeMenuUnder } from "../../components/native";
import { documentOf, isElement } from "../../components/realm";
import {
  CLIENT_NAMES,
  type ConnectClient,
  EXPLAIN_TEXT,
  listNames,
  SECTION_TEXT,
} from "../../data/connect-copy";
import { platformWords } from "../../data/platform";
import { AgentSymbol } from "../project/AgentMark";
import styles from "./AgentList.module.css";
import { absentAgents } from "./claude-group";
import type { Note, NoteButton } from "./connect-notes";
import { ErrorText } from "./Section";

/** How long a menu or popover takes to leave (--dur-fast), before it comes out of the page. */
const LEAVE_MS = 160;

/**
 * An agent's mark, bare (no tile), decorative: its name is always written beside it. `failed` adds a
 * small red dot on its corner; the reason is written beside it, so the dot is never alone.
 */
export function MarkTile({
  client,
  size = "default",
  failed = false,
}: {
  client: ConnectClient;
  size?: "default" | "medium" | "small";
  failed?: boolean;
}) {
  const px = size === "small" ? 14 : size === "medium" ? 16 : 20;
  return (
    <span
      className={styles.mark}
      data-size={size}
      data-failed={failed || undefined}
      aria-hidden="true"
    >
      <AgentSymbol client={client} size={px} />
      {failed && <i className={styles.failDot} />}
    </span>
  );
}

/** A success check mark; `draw` makes it draw itself once, as it comes into being. */
export function Connected({ draw }: { draw: boolean }) {
  return (
    <span className={styles.connected} data-draw={draw || undefined}>
      <svg className={styles.check} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
        <path d="M2.5 7.5 5.5 10.5 11.5 3.5" />
      </svg>
      {SECTION_TEXT.connected}
    </span>
  );
}

/** Keeps a popover in the page while it leaves, so it can fade out instead of vanishing. */
function usePresence(open: boolean) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return { present: open || mounted, leaving: !open };
}

/** Opens one of Claude's settings files; main answers a refusal with one sentence to show. */
function OpenFileButton({ label, path, first }: { label: string; path: string; first: boolean }) {
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <button
        type="button"
        className={controls.secondary}
        data-result-action={first || undefined}
        onClick={() => {
          setError(null);
          Promise.resolve()
            .then(() => window.kepler.openConfigFile?.(path))
            .catch(setError);
        }}
      >
        {label}
      </button>
      <ErrorText error={error} />
    </>
  );
}

/** The one thing to do beside a line: a button, a file to open or a page for the browser. */
export function NoteButtons({ buttons }: { buttons: NoteButton[] }) {
  return buttons.map((b, i) =>
    b.kind === "open_file" ? (
      <OpenFileButton key={b.label} label={b.label} path={b.path} first={i === 0} />
    ) : b.kind === "link" ? (
      <a
        key={b.label}
        className={`${controls.secondary} ${styles.linkButton}`}
        href={b.href}
        target="_blank"
        rel="noreferrer"
        data-result-action={i === 0 || undefined}
      >
        {b.label}
      </a>
    ) : (
      <button
        key={b.label}
        type="button"
        className={controls.secondary}
        aria-disabled={b.blocked || undefined}
        data-result-action={i === 0 || undefined}
        onClick={() => {
          if (!b.blocked) b.run();
        }}
      >
        {b.label}
      </button>
    ),
  );
}

/** A quieter line under a row, or under the head: words and at most one thing to do. */
export function NoteLine({ note }: { note: Note }) {
  return (
    <div className={styles.note} data-tone={note.tone}>
      <p className={styles.noteText} tabIndex={-1} data-result-line>
        {note.text}
      </p>
      {note.buttons.length > 0 && (
        <div className={styles.noteActions}>
          <NoteButtons buttons={note.buttons} />
        </div>
      )}
    </div>
  );
}

// ---- The ⋯ menu ----

export interface MenuItem {
  key: string;
  label: string;
  run: () => void;
  /** Starts something, so it waits while anything else is going (aria-disabled, never disabled). */
  blocked?: boolean;
}

/**
 * The ⋯ button and its small menu: arrow keys move, Esc closes and gives focus back to the button,
 * a click elsewhere closes. It grows from the button's top right corner.
 */
export function AgentMenu({
  name,
  items,
  disabled,
}: {
  name: string;
  items: MenuItem[];
  /** The row is busy (a Disconnect going): the button stays, so focus stays, and does nothing. */
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { present, leaving } = usePresence(open);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  // The first item takes focus; a press anywhere else closes the menu and gives the button focus
  // first, so a click on plain space doesn't leave focus nowhere (a click on a control still moves it).
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || button.current?.contains(target)) return;
      button.current?.focus();
      setOpen(false);
    };
    const page = documentOf(button.current);
    page.addEventListener("mousedown", onDown);
    return () => page.removeEventListener("mousedown", onDown);
  }, [open]);

  const show = (toggle: boolean) => {
    if (nativeMenus() && button.current)
      void openNativeMenuUnder(
        button.current,
        items.map((item) => ({ label: item.label, disabled: item.blocked, run: item.run })),
      );
    else setOpen((o) => !toggle || !o);
  };
  const entries = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
  ];
  const onMenuKey = (event: KeyboardEvent<HTMLElement>) => {
    const all = entries();
    const at = all.indexOf(documentOf(button.current).activeElement as HTMLElement);
    const focus = (i: number) => all[(i + all.length) % all.length]?.focus();
    switch (event.key) {
      case "Escape":
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
        break;
      case "ArrowDown":
        focus(at + 1);
        break;
      case "ArrowUp":
        focus(at - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(all.length - 1);
        break;
      case "Tab":
        setOpen(false);
        return;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className={styles.moreWrap}>
      <button
        ref={button}
        type="button"
        className={controls.icon}
        aria-label={SECTION_TEXT.moreFor(name)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={present ? id : undefined}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (!disabled) show(true);
        }}
        onKeyDown={(event) => {
          if (!disabled && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            show(false);
          }
        }}
      >
        <MoreIcon />
      </button>
      {present && (
        <div
          ref={menu}
          id={id}
          className={styles.menu}
          role="menu"
          aria-label={SECTION_TEXT.moreFor(name)}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
          onKeyDown={onMenuKey}
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={styles.menuItem}
              aria-disabled={item.blocked || undefined}
              onClick={() => {
                if (item.blocked) return;
                setOpen(false);
                button.current?.focus();
                item.run();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- "What does connecting change?" ----

/** The plain sentences for what connecting these agents does. No files, no diffs, no code. */
export function explainSentences(clients: readonly ConnectClient[], firstRun = false): string[] {
  const adds =
    clients.length > 0 && clients.length <= 3
      ? clients.map((c) => EXPLAIN_TEXT.addsTo(CLIENT_NAMES[c]))
      : [EXPLAIN_TEXT.addsToEach];
  return [
    ...adds,
    ...(clients.includes("claude-code") ? [EXPLAIN_TEXT.plugin] : []),
    EXPLAIN_TEXT.keeps,
    EXPLAIN_TEXT.backsUp,
    firstRun ? EXPLAIN_TEXT.undoLater : EXPLAIN_TEXT.undo,
  ];
}

/** The nearest box round `el` that clips what overflows it (a scrolling body), or the window. */
function clipTop(el: Element): number {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY, overflow } = getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(`${overflowY} ${overflow}`))
      return node.getBoundingClientRect().top;
  }
  return 0;
}

/**
 * A link under the list that opens a small popover, scaling from the link's corner: focus moves
 * into it. Esc, or the link pressed again, closes it and gives the link focus back; a press
 * elsewhere only closes it and leaves focus where that press put it. It opens upward, or downward
 * when the box it sits in (first run's scrolling card body) has no room above.
 */
export function ExplainPopover({
  clients,
  firstRun = false,
}: {
  clients: readonly ConnectClient[];
  /** In first-run setup: the last sentence says "later in Settings". */
  firstRun?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { present, leaving } = usePresence(open);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  const [below, setBelow] = useState(false);

  // Measured before it is painted: upward unless the clipping box can't show it there.
  useLayoutEffect(() => {
    if (!open) return;
    const pop = dialog.current;
    const link = trigger.current;
    if (!pop || !link) return;
    const height = pop.offsetHeight;
    if (height <= 0) return;
    const room = link.getBoundingClientRect().top - clipTop(link);
    setBelow(room < height + 6);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    dialog.current?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (dialog.current?.contains(target) || trigger.current?.contains(target)) return;
      // Focus leaves with the popover, as the press would take it (to what was pressed, or
      // nowhere): never pulled back to the link, nor left in a popover about to go.
      const active = documentOf(trigger.current).activeElement;
      if (isElement(active) && dialog.current?.contains(active)) active.blur();
      setOpen(false);
    };
    const page = documentOf(trigger.current);
    page.addEventListener("mousedown", onDown);
    return () => page.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc is caught from anywhere inside the link and its popover
    <div
      className={styles.under}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
      onBlur={(event) => {
        // Tabbing (or any focus move) out of the link and its popover closes it, as a press elsewhere
        // does. Focus that goes nowhere (the window losing it) leaves it open.
        const next = event.relatedTarget;
        if (open && isElement(next) && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.explainButton}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={present ? id : undefined}
        onClick={() => {
          setOpen((o) => !o);
          trigger.current?.focus();
        }}
      >
        {EXPLAIN_TEXT.open}
      </button>
      {present && (
        <div
          ref={dialog}
          id={id}
          className={styles.explain}
          role="dialog"
          aria-label={EXPLAIN_TEXT.title}
          tabIndex={-1}
          data-side={below ? "below" : undefined}
          data-explain=""
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          <h3 className={styles.explainTitle}>{EXPLAIN_TEXT.title}</h3>
          <ul className={styles.explainList}>
            {explainSentences(clients, firstRun).map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---- The success banner ----

/**
 * Opens above the list when a run connected something: the agents' marks, a line that draws, then
 * Kepler's own mark, and what to do next. Always in the page (the region that announces it, and the
 * height that opens); its content comes and goes.
 */
export function JoinedBanner({
  clients,
  next,
}: {
  clients: readonly ConnectClient[];
  next: string;
}) {
  const open = clients.length > 0;
  const names = listNames(clients.map((c) => CLIENT_NAMES[c]));
  return (
    <div className={styles.joined} data-open={open || undefined}>
      <div className={styles.joinedClip} role="status">
        {open && (
          <div className={styles.banner}>
            <span className={styles.tie} aria-hidden="true">
              <span className={styles.tieMarks}>
                {clients.map((c) => (
                  <MarkTile key={c} client={c} size="medium" />
                ))}
              </span>
              <span className={styles.tieLine} />
              <span className={styles.tieLogo}>
                <Logo size={26} />
              </span>
            </span>
            <div className={styles.bannerText} tabIndex={-1} data-banner-line>
              <p className={styles.bannerTitle}>{SECTION_TEXT.joined(names, clients.length > 1)}</p>
              {next && <p className={styles.bannerNext}>{next}</p>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- The agents that aren't on this PC ----

/**
 * One row at the foot of the list: their bare marks, "N not on this PC", and a chevron that opens a
 * row each. The names stay in its accessible name and its tooltip.
 */
export function AbsentFold({
  clients,
  expanded,
  listId,
  onToggle,
}: {
  clients: readonly ConnectClient[];
  expanded: boolean;
  listId: string;
  onToggle: () => void;
}): ReactNode {
  if (clients.length === 0) return null;
  // Both Claude apps missing count as one Claude: one mark, one name, one in the count.
  const agents = absentAgents(clients);
  const names = listNames(agents.map((a) => a.name));
  const full = SECTION_TEXT.absentFold(names, agents.length > 1);
  return (
    <button
      type="button"
      className={styles.fold}
      aria-label={full}
      title={full}
      aria-expanded={expanded}
      aria-controls={listId}
      onClick={onToggle}
    >
      <span className={styles.stack}>
        {agents.map(({ client }) => (
          <MarkTile key={client} client={client} size="small" />
        ))}
      </span>
      <span className={styles.foldText}>
        <span className={styles.foldCount}>{agents.length}</span> not on {platformWords().machine}
      </span>
      <span className={styles.chevron} aria-hidden="true">
        <ChevronIcon />
      </span>
    </button>
  );
}
