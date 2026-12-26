import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./ConfirmDialog.module.css";
import controls from "./controls.module.css";
import { askNative, nativeAlerts, panelOf, plainText } from "./native";
import { documentOf, isElement } from "./realm";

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
  /** On a Mac, one button each in place of the confirm button: "Keep this one", "Keep that one". */
  alternatives?: { label: string; run(): void }[];
}

/**
 * A question that must be answered before going on: Delete forever, Discard a new memory. It
 * sits above everything (it is put at the end of the page, outside the panel's stacking), keeps
 * focus inside itself, starts on the safe answer and gives focus back when it closes. Esc is
 * the safe answer; it stops there, so the window's Esc chain doesn't also close the panel.
 */
export function ConfirmDialog(props: Props) {
  return nativeAlerts() ? <MacAlert {...props} /> : <PageDialog {...props} />;
}

/** The same question as a system alert on the window it is asked in. A failure asks it again. */
function MacAlert(props: Props) {
  const place = useRef<HTMLSpanElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [answered, setAnswered] = useState(false);
  const { busy = false, error } = props;
  const waiting = answered && (busy || !error);
  useEffect(() => {
    if (waiting) return;
    let gone = false;
    // After this pass, so a dialog that is taken away at once (StrictMode) never asks.
    const timer = setTimeout(async () => {
      const p = latest.current;
      const before = documentOf(place.current).activeElement;
      const choices = p.alternatives ?? [{ label: p.confirmLabel, run: p.onConfirm }];
      const detail = [plainText(p.children).replace(/\s+/g, " ").trim(), p.error]
        .filter(Boolean)
        .join("\n\n");
      const index = await askNative({
        message: p.title,
        detail: detail || undefined,
        buttons: [...choices.map((c) => c.label), p.cancelLabel ?? "Cancel"],
        warning: p.destructive,
        panel: panelOf(place.current),
      });
      if (gone) return;
      if (isElement(before) && before.isConnected) before.focus();
      const choice = choices[index];
      if (!choice) return latest.current.onCancel();
      setAnswered(true);
      if (p.alternatives) choice.run();
      else latest.current.onConfirm();
    });
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [waiting]);
  return <span ref={place} hidden />;
}

function PageDialog({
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
  const cancel = useRef<HTMLButtonElement>(null);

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
    <div className={styles.backdrop}>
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
