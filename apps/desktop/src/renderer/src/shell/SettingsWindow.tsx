import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { SettingsSheet } from "../sheets/SettingsSheet";
import { useAppState } from "../state/app-state";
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
        data-glass-pane=""
        aria-label="Settings"
        aria-modal={open || undefined}
        onKeyDown={cycleFocus}
      >
        <SettingsSheet />
      </div>
    </div>
  );
}
