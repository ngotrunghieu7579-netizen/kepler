// The right-click menu of a moon (space spec §6.2): Open, Edit, Pin or Unpin, Link to…, Archive
// (with the undo toast). It is the app's own menu, not Claude's: every item is something the
// reading panel can do too. Esc closes it first (app-state); a click elsewhere closes it.
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useArchiveMemory, useUpdateMemory } from "../data/mutations";
import { useSpaceScene } from "../data/queries";
import { useUndo } from "../data/undo";
import { useAppState } from "../state/app-state";
import styles from "./MoonMenu.module.css";

const EDGE = 8;

/** What the toast says when a menu action fails: what, on which memory, and why. */
export function failureText(verb: string, title: string, error: unknown): string {
  const reason = (error instanceof Error ? error.message : String(error ?? "")).trim();
  const said = `Couldn't ${verb} “${title}”.`;
  if (!reason) return said;
  return `${said} ${reason}${/[.!?]$/.test(reason) ? "" : "."}`;
}

export function MoonMenu() {
  const [state, dispatch] = useAppState();
  const menu = state.moonMenu;
  const close = useCallback(() => dispatch({ type: "closeMoonMenu" }), [dispatch]);
  if (!menu) return null;
  return (
    <Menu key={`${menu.id}:${menu.x}:${menu.y}`} id={menu.id} x={menu.x} y={menu.y} close={close} />
  );
}

function Menu({ id, x, y, close }: { id: string; x: number; y: number; close(): void }) {
  const [, dispatch] = useAppState();
  const scene = useSpaceScene();
  const moon = scene.data?.moons.find((m) => m.id === id);
  const update = useUpdateMemory();
  const archive = useArchiveMemory();
  const { notify } = useUndo();
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });

  // Kept inside the window: opened near an edge, it opens toward the inside.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setAt({
      x: Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE)),
      y: Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE)),
    });
  }, [x, y]);

  // Once the menu is there (the scene may still be on its way).
  const present = moon !== undefined;
  useEffect(() => {
    if (!present) return;
    // Where focus was before: it goes back there when the menu closes (SP-27).
    const before = document.activeElement;
    const menuEl = ref.current;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    // A press anywhere else closes it; the click on the space then does its own thing.
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    // So does anything that moves the space under it: a zoom, a new window size, another
    // window in front (SP-26). It would point at nothing.
    const onWheel = (event: WheelEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("wheel", onWheel, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      // Not when a press put focus somewhere else on its way out.
      const now = document.activeElement;
      const lost =
        now === null || now === document.body || !now.isConnected || menuEl?.contains(now);
      if (lost && before instanceof HTMLElement && before !== document.body && before.isConnected)
        before.focus();
    };
  }, [close, present]);

  // The memory went (archived elsewhere, deleted): nothing to act on.
  useEffect(() => {
    if (scene.data && !moon) close();
  }, [scene.data, moon, close]);

  if (!moon) return null;

  // A failure says so in the toast, with the reason (SP-18).
  const failed = (verb: string) => (error: unknown) => notify(failureText(verb, moon.title, error));

  const items = [
    { label: "Open", run: () => dispatch({ type: "selectMemory", id }) },
    { label: "Edit", run: () => dispatch({ type: "selectMemory", id, intent: "edit" }) },
    {
      label: moon.pinned ? "Unpin" : "Pin",
      run: () =>
        void update
          .mutateAsync({ id, pinned: !moon.pinned })
          .catch(failed(moon.pinned ? "unpin" : "pin")),
    },
    { label: "Link to…", run: () => dispatch({ type: "selectMemory", id, intent: "link" }) },
    { label: "Archive", run: () => void archive.mutateAsync({ id }).catch(failed("archive")) },
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const from = entries.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => entries[(i + entries.length) % entries.length]?.focus();
    if (event.key === "ArrowDown") focus(from + 1);
    else if (event.key === "ArrowUp") focus(from - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(entries.length - 1);
    else if (event.key === "Tab") return close();
    else return;
    event.preventDefault();
  };

  return (
    <div
      ref={ref}
      className={styles.menu}
      style={{ left: at.x, top: at.y }}
      role="menu"
      aria-label={`Memory: ${moon.title}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // The browser's own menu has nothing to offer here.
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className={styles.title} aria-hidden="true">
        {moon.title}
      </div>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={styles.item}
          onClick={() => {
            close();
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
