import type { JobStatus } from "@kepler/backend/protocol";
import { type FocusEvent, type Ref, useEffect, useId, useRef } from "react";
import { type ConnectSnapshot, oneTap, useConnect } from "../data/connect";
import { CHIP_TEXT, runningText } from "../data/connect-copy";
import { useJobStatus } from "../data/queries";
import { useAppState } from "../state/app-state";
import { Activity } from "./Activity";
import styles from "./StatusChip.module.css";

export interface ChipMessage {
  text: string;
  /** The Settings section that says more. */
  target: "background-work" | "summaries" | "claude";
  /** Something is going: the mark is an open arc, not a hollow ring. */
  busy?: true;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The store's part of the snapshot the chip and Activity read. */
export type ConnectView = Pick<ConnectSnapshot, "status" | "run" | "repairing" | "repairDeciding">;

/**
 * What to say about the connections, from the connect store only (CF-15): the repair or a run
 * going, then a Claude app on this PC that isn't connected or is out of date (or Claude Code that
 * Kepler can't find, when nothing else is), then Codex out of date. Apps that aren't on this PC never count; Codex not connected has its own button in
 * Settings, so it isn't news. Nothing before the status is known, or when its read failed.
 */
export function connectionMessage(connect: ConnectView | null): ChipMessage | null {
  if (!connect) return null;
  if (connect.repairing) return { text: CHIP_TEXT.repairing, target: "claude", busy: true };
  if (connect.run?.state === "running")
    return { text: runningText(connect.run), target: "claude", busy: true };
  const { status } = connect;
  // While the back end decides whether to repair, the state may be about to change: say nothing.
  if (!status || connect.repairDeciding) return null;
  const tap = oneTap(status)?.kind;
  if (tap === "connect") return { text: CHIP_TEXT.notConnected, target: "claude" };
  if (tap === "reconnect") return { text: CHIP_TEXT.outOfDate, target: "claude" };
  if (tap === "locate") return { text: CHIP_TEXT.codeUnfound, target: "claude" };
  if (status.codex.present && status.codex.state === "out_of_date")
    return { text: CHIP_TEXT.codexOutOfDate, target: "claude" };
  return null;
}

/**
 * The one thing most worth saying, or null when there is nothing. In order: failed jobs,
 * summaries waiting for Claude, summaries running, paused, then connections. Jobs that are merely
 * waiting are not worth a chip.
 */
export function chipMessage(
  status: JobStatus | undefined,
  connect: ConnectView | null,
): ChipMessage | null {
  if (status) {
    if (status.failed > 0) {
      return { text: `${plural(status.failed, "job", "jobs")} failed`, target: "background-work" };
    }
    if (status.waitingForClaude > 0) {
      return {
        text: `${plural(status.waitingForClaude, "session", "sessions")} waiting for Claude to be ready`,
        target: "summaries",
      };
    }
    if (status.running > 0) {
      return {
        text: `Summarizing ${plural(status.running, "session", "sessions")}`,
        target: "background-work",
        busy: true,
      };
    }
    if (status.paused) return { text: "Summaries are paused", target: "background-work" };
  }
  return connectionMessage(connect);
}

interface Props {
  status: JobStatus | undefined;
  /** The connect store's snapshot; null where there is none (it says nothing then). */
  connect?: ConnectView | null;
  open: boolean;
  onToggle(): void;
  /** The chip's button, while it shows. */
  chipRef?: Ref<HTMLButtonElement>;
  /** Watches focus inside the chip and Activity (JobStatusChip). */
  onFocus?: (e: FocusEvent) => void;
}

/**
 * A quiet chip, only when there is something to say. It opens the Activity popover, which says
 * the rest. Polite, so a new message is announced.
 */
export function StatusChip({ status, connect = null, open, onToggle, chipRef, onFocus }: Props) {
  const message = chipMessage(status, connect);
  const popover = useId();
  const busy = (status?.running ?? 0) > 0 || message?.busy === true;
  const failed = (status?.failed ?? 0) > 0;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be put back when the focused control goes away
    <div className={styles.slot} data-activity="" onFocus={onFocus}>
      <div aria-live="polite">
        {message && (
          <button
            ref={chipRef}
            type="button"
            className={styles.chip}
            aria-expanded={open}
            aria-controls={open ? popover : undefined}
            onClick={onToggle}
          >
            <span className={styles.mark} data-busy={busy ? "" : undefined} aria-hidden="true" />
            <span className={styles.text}>{message.text}</span>
            {failed && <span className={styles.failed} aria-hidden="true" />}
          </button>
        )}
      </div>
      {open && message !== null && <Activity id={popover} status={status} open />}
    </div>
  );
}

/** The chip with its data and the Activity popover's state. */
export function JobStatusChip() {
  const [state, dispatch] = useAppState();
  const status = useJobStatus();
  const connect = useConnect();
  // Nothing left to say (Retry cleared it): the chip goes, and Activity closes with it, so the
  // next Esc isn't spent on it and it doesn't open by itself when there is news again.
  const silent = chipMessage(status.data, connect) === null;
  useEffect(() => {
    if (silent && state.activityOpen) dispatch({ type: "closeActivity" });
  }, [silent, state.activityOpen, dispatch]);
  // Esc in Activity, a run or repair that ends, Retry that clears the last failed job: the
  // focused control goes away. Focus goes back to the chip, or to the top bar's search when the
  // chip is gone too, never <body> (B-I1). Focus the person moved elsewhere is left alone.
  const chip = useRef<HTMLButtonElement>(null);
  const inside = useRef<Element | null>(null);
  useEffect(() => {
    const was = inside.current;
    if (!was || was.isConnected) return;
    inside.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    if (chip.current?.isConnected) chip.current.focus();
    else dispatch({ type: "focusSearch" });
  });
  return (
    <StatusChip
      status={status.data}
      connect={connect}
      open={state.activityOpen}
      onToggle={() => dispatch({ type: "toggleActivity" })}
      chipRef={chip}
      onFocus={(e) => {
        inside.current = e.target instanceof Element ? e.target : null;
      }}
    />
  );
}
