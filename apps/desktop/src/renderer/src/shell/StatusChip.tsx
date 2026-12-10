import type { JobStatus } from "@kepler/backend/protocol";
import { useEffect, useId } from "react";
import { useJobStatus } from "../data/queries";
import { useAppState } from "../state/app-state";
import { Activity } from "./Activity";
import styles from "./StatusChip.module.css";

export interface ChipMessage {
  text: string;
  /** The Settings section that says more. */
  target: "background-work" | "summaries" | "claude";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The one thing most worth saying about background work, or null when there is nothing. In order:
 * failed jobs, summaries waiting for Claude, summaries running, paused, then connections.
 * Jobs that are merely waiting are not worth a chip.
 */
export function chipMessage(status: JobStatus): ChipMessage | null {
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
    };
  }
  if (status.paused) return { text: "Summaries are paused", target: "background-work" };
  if (status.claudeCode === "not_connected") {
    return { text: "Claude isn't connected", target: "claude" };
  }
  if (status.claudeCode === "out_of_date" || status.claudeDesktop === "out_of_date") {
    return { text: "Claude needs reconnecting", target: "claude" };
  }
  return null;
}

interface Props {
  status: JobStatus | undefined;
  open: boolean;
  onToggle(): void;
}

/**
 * A quiet chip, only when there is something to say. It opens the Activity popover, which says
 * the rest. Polite, so a new message is announced.
 */
export function StatusChip({ status, open, onToggle }: Props) {
  const message = status ? chipMessage(status) : null;
  const popover = useId();
  const busy = (status?.running ?? 0) > 0;
  const failed = (status?.failed ?? 0) > 0;
  return (
    <div className={styles.slot} data-activity="">
      <div aria-live="polite">
        {message && (
          <button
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
      {status && <ActivityLayer id={popover} status={status} open={open && message !== null} />}
    </div>
  );
}

/** The popover is in the page only while open: like every menu, it closes at once. */
function ActivityLayer({ id, status, open }: { id: string; status: JobStatus; open: boolean }) {
  return open ? <Activity id={id} status={status} open={open} /> : null;
}

/** The chip with its data and the Activity popover's state. */
export function JobStatusChip() {
  const [state, dispatch] = useAppState();
  const status = useJobStatus();
  // Nothing left to say (Retry cleared it): the chip goes, and Activity closes with it, so the
  // next Esc isn't spent on it and it doesn't open by itself when there is news again.
  const silent = !status.data || chipMessage(status.data) === null;
  useEffect(() => {
    if (silent && state.activityOpen) dispatch({ type: "closeActivity" });
  }, [silent, state.activityOpen, dispatch]);
  return (
    <StatusChip
      status={status.data}
      open={state.activityOpen}
      onToggle={() => dispatch({ type: "toggleActivity" })}
    />
  );
}
