import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { leaveBehind } from "../shell/leaveBehind";
import styles from "./ConfirmDialog.module.css";
import controls from "./controls.module.css";

interface Props {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  cancelLabel?: string;
  onConfirm(): void;
  onCancel(): void;
  /** While the confirmed action runs: both buttons wait. */
  busy?: boolean;
  error?: string | null;
}

/**
 * A question that must be answered before going on: Delete forever, Discard a new memory. It
 * sits above everything (it is put at the end of the page, outside the panel's stacking), keeps
 * focus inside itself, starts on the safe answer and gives focus back when it closes. Esc is
 * the safe answer; it stops there, so the window's Esc chain doesn't also close the panel.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  destructive = false,
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
  busy = false,
  error,
}: Props) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const layer = backdrop.current;
    return () => leaveBehind(layer);
  }, []);

  useEffect(() => {
    const before = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const buttons = [...(dialog.current?.querySelectorAll("button") ?? [])];
    const first = buttons[0];
    const last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  return createPortal(
    <div ref={backdrop} className={styles.backdrop}>
      <div
        ref={dialog}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={children ? `${id}-body` : undefined}
        onKeyDown={onKeyDown}
      >
        <h2 className={styles.title} id={`${id}-title`}>
          {title}
        </h2>
        {children && (
          <div className={styles.body} id={`${id}-body`}>
            {children}
          </div>
        )}
        {error && (
          <p className={controls.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button
            ref={cancel}
            type="button"
            className={controls.secondary}
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={destructive ? controls.danger : controls.primary}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
