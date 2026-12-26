import { useEffect, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { GlassPanel, nativePanels } from "../components/GlassPanel";
import { ClearIcon } from "../components/icons";
import { useUndo } from "../data/undo";
import styles from "./Toast.module.css";
import { useLinger } from "./useLinger";

/** How long the toast stays when nobody is pointing at it or focused in it. */
export const TOAST_MS = 6_000;

/** How long the toast takes to fade away (--dur-fast): nobody asked it to go, so it doesn't vanish. */
const LEAVE_MS = 160;

interface Message {
  text: string;
  canUndo: boolean;
}

/**
 * The undo toast: each change made in the app says what it did, with Undo (Ctrl+Z does the
 * same). It hides after a few seconds, but not while hovered or focused. Each undo that worked
 * says what it undid (a Ctrl+Z long after the change is otherwise silent); a failed one says why.
 * `covered`: setup or the tour is over the window, so a Mac's panel would show above it.
 * The live region is always in the page so screen readers hear each new message.
 */
export function Toast({ covered = false }: { covered?: boolean }) {
  const { lastLabel, error, pushes, undoneLabel, undos, undoLast, notice, notices } = useUndo();
  const [message, setMessage] = useState<Message | null>(null);
  const [held, setHeld] = useState(false);
  const [native] = useState(nativePanels);
  const seenNotices = useRef(notices);
  const seenPushes = useRef(pushes);
  const seenLabel = useRef(lastLabel);
  const seenUndos = useRef(undos);

  useEffect(() => {
    const pushed = pushes !== seenPushes.current;
    const changed = lastLabel !== seenLabel.current;
    seenPushes.current = pushes;
    seenLabel.current = lastLabel;
    if (pushed && lastLabel) setMessage({ text: lastLabel, canUndo: true });
    // An undo (the button or Ctrl+Z) took the entry off the stack: its offer is gone.
    else if (changed) setMessage((m) => (m?.canUndo ? null : m));
  }, [pushes, lastLabel]);

  useEffect(() => {
    if (error) setMessage({ text: `Couldn't undo it. ${error}`, canUndo: false });
  }, [error]);

  useEffect(() => {
    if (undos === seenUndos.current) return;
    seenUndos.current = undos;
    if (undoneLabel) setMessage({ text: `Undone: ${undoneLabel}`, canUndo: false });
  }, [undos, undoneLabel]);

  // Something that failed or can't be undone says so (notify), with no Undo.
  useEffect(() => {
    if (notices === seenNotices.current) return;
    seenNotices.current = notices;
    if (notice) setMessage({ text: notice, canUndo: false });
  }, [notices, notice]);

  useEffect(() => {
    if (!message || held) return;
    const timer = setTimeout(() => setMessage(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, held]);

  const undo = () => {
    setMessage(null);
    setHeld(false);
    void undoLast();
  };

  const shown = useLinger(message, LEAVE_MS);
  const leaving = message === null;

  const toast = shown && (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointing at the toast only keeps it on screen
    <div
      className={styles.toast}
      data-leaving={leaving ? "" : undefined}
      inert={leaving}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setHeld(false);
      }}
    >
      <span className={styles.text}>{shown.text}</span>
      {shown.canUndo && (
        <button type="button" className={styles.undo} onClick={undo}>
          Undo
        </button>
      )}
      {!shown.canUndo && (
        <button
          type="button"
          className={controls.icon}
          aria-label="Dismiss"
          onClick={() => setMessage(null)}
        >
          <ClearIcon />
        </button>
      )}
    </div>
  );
  return (
    <div role="status" aria-label="Undo" className={styles.region}>
      {/* A Mac shows it in a window of its own; it is read out from here all the same. */}
      {native && shown && <span className={controls.hidden}>{shown.text}</span>}
      <GlassPanel name="memento-toast" open={!leaving && !covered}>
        {toast}
      </GlassPanel>
    </div>
  );
}
