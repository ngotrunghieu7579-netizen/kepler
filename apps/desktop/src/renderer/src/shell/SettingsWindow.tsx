import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GlassPanel } from "../components/GlassPanel";
import { SettingsSheet } from "../sheets/SettingsSheet";
import { type Action, AppStateContext, useAppState } from "../state/app-state";
import styles from "./SettingsWindow.module.css";

// Portal-based confirmation dialogs handle their own keys. Keep the Settings tab order
// inside the window, including controls revealed by a disclosure or a section change.
function cycleFocus(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "Tab" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
  const controls = [
    ...e.currentTarget.querySelectorAll<HTMLElement>(
      "button,input,select,textarea,summary,a[href],[tabindex]",
    ),
  ].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      el.checkVisibility?.({ visibilityProperty: true }) !== false &&
      !el.closest("[inert]"),
  );
  const first = controls[0],
    last = controls.at(-1);
  if (e.shiftKey && (e.target === first || (e.target as HTMLElement).matches("main"))) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && e.target === last) {
    e.preventDefault();
    first?.focus();
  }
}

export function SettingsWindow({ open }: { open: boolean }) {
  const [, dispatch] = useAppState();
  // Capture the opener before React commits inert, which can already blur it in Chromium.
  const [previous, setPrevious] = useState(() => document.activeElement);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPrevious(document.activeElement);
  }
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    // Reopening during the exit keeps SheetFrame mounted, so its mount effect won't refocus.
    const surface = dialog.current;
    surface?.querySelector("main")?.focus({ preventScroll: true });
    return () => {
      // Wait until React has removed inert from the workspace.
      queueMicrotask(() => {
        if (
          previous instanceof HTMLElement &&
          previous.isConnected &&
          (document.activeElement === document.body || surface?.contains(document.activeElement))
        )
          previous.focus({ preventScroll: true });
      });
    };
  }, [previous, open]);
  return (
    <div
      className={styles.place}
      inert={!open}
      aria-hidden={!open || undefined}
      data-closing={!open || undefined}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && event.button === 0) {
          event.preventDefault();
          dispatch({ type: "closeSheet" });
        }
      }}
    >
      <div
        ref={dialog}
        className={styles.window}
        role="dialog"
        aria-label="Settings"
        aria-modal={open || undefined}
        onKeyDown={cycleFocus}
      >
        <SettingsSheet />
      </div>
    </div>
  );
}

/**
 * Settings on a Mac: a window with its own traffic lights, beside the workspace rather than over it.
 * Its close is its own; anything else it asks for happens in the main window, which comes forward.
 */
export function MacSettings() {
  const [state, dispatch] = useAppState();
  const { settingsWindow } = state;
  const close = useCallback(() => dispatch({ type: "closeSettings" }), [dispatch]);
  const act = useCallback(
    (action: Action) => {
      if (action.type === "closeSheet") return close();
      dispatch(action);
      if (action.type !== "openSheet" || action.sheet !== "settings")
        void window.kepler.focusMain?.();
    },
    [dispatch, close],
  );
  const seq = settingsWindow?.seq;
  const target = settingsWindow?.target;
  const value = useMemo<[typeof state, typeof act]>(
    () => [{ ...state, sheet: "settings", sheetTarget: target, sheetSeq: seq }, act],
    [state, target, seq, act],
  );
  // Asked for again while it is open: it comes forward, at the section asked for.
  useEffect(() => {
    if (seq && seq > 1)
      void window.kepler.placePanel?.({ name: "memento-settings", open: true, focus: true });
  }, [seq]);
  if (!settingsWindow) return null;
  return (
    <GlassPanel name="memento-settings" open standalone focus onClose={close}>
      <AppStateContext.Provider value={value}>
        <div className={styles.mac} role="dialog" aria-label="Settings">
          <div className={styles.macBar} />
          <SettingsSheet />
        </div>
      </AppStateContext.Provider>
    </GlassPanel>
  );
}
