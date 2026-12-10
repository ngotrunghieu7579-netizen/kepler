import type { JobStatus } from "@kepler/backend/protocol";
import { type ReactNode, useEffect } from "react";
import { useHostMutation } from "../data/mutations";
import { useRefreshSettings } from "../data/queries";
import { useAppState } from "../state/app-state";
import styles from "./Activity.module.css";

type Mark = "busy" | "waiting" | "failed";

interface Row {
  key: string;
  mark: Mark;
  text: string;
  /** A quiet word on the right, or an action. */
  end: ReactNode;
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What background work is doing, in a small popover over the status chip: one row per kind of
 * job with its count, and the one thing to do about it in place (Retry, Resume, Connect).
 * The back end reports counts, not each job, so the rows are counts; Settings → Background work
 * has the rest.
 */
export function Activity({ id, status, open }: { id: string; status: JobStatus; open: boolean }) {
  const [, dispatch] = useAppState();
  const refresh = useRefreshSettings();
  const retry = useHostMutation("retryFailedJobs");
  const pause = useHostMutation("setSummariesPaused");

  // A click anywhere else closes it (the chip toggles it itself).
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-activity]")) return;
      dispatch({ type: "closeActivity" });
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, dispatch]);

  const settings = (target: string) => dispatch({ type: "openSheet", sheet: "settings", target });
  const retryAll = () => retry.mutate({}, { onSuccess: () => refresh("jobStatus") });
  const action = (label: string, onClick: () => void, danger = false) => (
    <button
      type="button"
      className={danger ? styles.retryFailed : styles.action}
      disabled={retry.isPending || pause.isPending}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const word = (text: string) => <span className={styles.word}>{text}</span>;

  const rows: Row[] = [];
  if (status.running > 0) {
    rows.push({
      key: "running",
      mark: "busy",
      text: `Summarizing ${plural(status.running, "session", "sessions")}`,
      end: word("running"),
    });
  }
  if (status.waiting > 0) {
    rows.push({
      key: "waiting",
      mark: "waiting",
      text: plural(status.waiting, "job waiting", "jobs waiting"),
      end: word("queued"),
    });
  }
  if (status.waitingForClaude > 0) {
    rows.push({
      key: "claude",
      mark: "waiting",
      text: `${plural(status.waitingForClaude, "summary waits", "summaries wait")} for Claude`,
      end: action("Retry", retryAll),
    });
  }
  if (status.failed > 0) {
    rows.push({
      key: "failed",
      mark: "failed",
      text: `${plural(status.failed, "job", "jobs")} failed`,
      end: action("Retry", retryAll, true),
    });
  }
  if (status.paused) {
    rows.push({
      key: "paused",
      mark: "waiting",
      text: "Summaries are paused",
      end: action("Resume", () =>
        pause.mutate({ paused: false }, { onSuccess: () => refresh("jobStatus") }),
      ),
    });
  }
  if (status.claudeCode === "not_connected") {
    rows.push({
      key: "connection",
      mark: "waiting",
      text: "Claude isn't connected",
      end: action("Connect", () => settings("claude")),
    });
  } else if (status.claudeCode === "out_of_date" || status.claudeDesktop === "out_of_date") {
    rows.push({
      key: "connection",
      mark: "waiting",
      text: "Claude needs reconnecting",
      end: action("Reconnect", () => settings("claude")),
    });
  }

  const error = retry.error ?? pause.error;

  return (
    <div
      id={id}
      className={styles.popover}
      role="dialog"
      aria-label="Activity"
      data-open={open ? "" : undefined}
      data-activity=""
      inert={!open}
    >
      <div className={styles.head}>
        <span className={styles.title}>Activity</span>
        <button type="button" className={styles.action} onClick={() => settings("background-work")}>
          Settings
        </button>
      </div>
      {rows.length === 0 && <p className={styles.quiet}>Nothing is running.</p>}
      <ul className={styles.rows}>
        {rows.map((row) => (
          <li key={row.key} className={styles.row} data-mark={row.mark}>
            <span className={styles.mark} aria-hidden="true" />
            <span className={styles.text}>{row.text}</span>
            {row.end}
          </li>
        ))}
      </ul>
      {error && (
        <p className={styles.error} role="alert">
          {error instanceof Error ? error.message : String(error)}
        </p>
      )}
    </div>
  );
}
