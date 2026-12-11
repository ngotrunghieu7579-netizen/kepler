import type { JobStatus } from "@kepler/backend/protocol";
import { type ReactNode, useEffect } from "react";
import { connectAndShow, oneTap, useConnect } from "../data/connect";
import { CHIP_TEXT, type ConnectClient, runningText } from "../data/connect-copy";
import { useHostMutation } from "../data/mutations";
import { useRefreshSettings } from "../data/queries";
import { errorSentence } from "../rpc";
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
 * has the rest. The connection rows read the connect store (CF-15); their Connect is its one tap,
 * which opens Settings → Claude so the progress shows (CF-16).
 */
export function Activity({
  id,
  status,
  open,
}: {
  id: string;
  /** Undefined while jobStatus can't be read: the connection rows still show. */
  status: JobStatus | undefined;
  open: boolean;
}) {
  const [, dispatch] = useAppState();
  const connect = useConnect();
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
  // aria-disabled, not disabled, while a connect, a disconnect or a repair goes: focus stays put.
  const connectAction = (label: string, clients?: ConnectClient[]) => (
    <button
      type="button"
      className={styles.action}
      aria-disabled={connect.busy || undefined}
      onClick={() => {
        if (connect.busy) return;
        connectAndShow(() => settings("claude"), clients);
      }}
    >
      {label}
    </button>
  );

  const rows: Row[] = [];
  if (status && status.running > 0) {
    rows.push({
      key: "running",
      mark: "busy",
      text: `Summarizing ${plural(status.running, "session", "sessions")}`,
      end: word("running"),
    });
  }
  if (status && status.waiting > 0) {
    rows.push({
      key: "waiting",
      mark: "waiting",
      text: plural(status.waiting, "job waiting", "jobs waiting"),
      end: word("queued"),
    });
  }
  if (status && status.waitingForClaude > 0) {
    rows.push({
      key: "claude",
      mark: "waiting",
      text: `${plural(status.waitingForClaude, "summary waits", "summaries wait")} for Claude`,
      end: action("Retry", retryAll),
    });
  }
  if (status && status.failed > 0) {
    rows.push({
      key: "failed",
      mark: "failed",
      text: `${plural(status.failed, "job", "jobs")} failed`,
      end: action("Retry", retryAll, true),
    });
  }
  if (status?.paused) {
    rows.push({
      key: "paused",
      mark: "waiting",
      text: "Summaries are paused",
      end: action("Resume", () =>
        pause.mutate({ paused: false }, { onSuccess: () => refresh("jobStatus") }),
      ),
    });
  }
  const openSettings = (
    <button type="button" className={styles.action} onClick={() => settings("claude")}>
      {CHIP_TEXT.openSettings}
    </button>
  );
  rows.push(...connectionRows(connect, word, connectAction, openSettings));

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
          {errorSentence(error)}
        </p>
      )}
    </div>
  );
}

/** The connection rows: what is going, or what a Claude app (or Codex) on this PC needs. */
function connectionRows(
  connect: ReturnType<typeof useConnect>,
  word: (text: string) => ReactNode,
  connectAction: (label: string, clients?: ConnectClient[]) => ReactNode,
  openSettings: ReactNode,
): Row[] {
  if (connect.repairing)
    return [{ key: "connection", mark: "busy", text: CHIP_TEXT.repairing, end: word("running") }];
  if (connect.run?.state === "running")
    return [
      { key: "connection", mark: "busy", text: runningText(connect.run), end: word("running") },
    ];
  const { status } = connect;
  // While the back end decides whether to repair, the state may be about to change: no row yet.
  if (!status || connect.repairDeciding) return [];
  const rows: Row[] = [];
  const tap = oneTap(status);
  if (tap?.kind === "connect")
    rows.push({
      key: "connection",
      mark: "waiting",
      text: CHIP_TEXT.notConnected,
      end: connectAction(CHIP_TEXT.connect, tap.clients),
    });
  else if (tap?.kind === "reconnect")
    rows.push({
      key: "connection",
      mark: "waiting",
      text: CHIP_TEXT.outOfDate,
      end: connectAction(CHIP_TEXT.reconnect, tap.clients),
    });
  else if (tap?.kind === "locate")
    // A tap could only fail: Settings → Claude has Locate claude.exe…; nothing runs.
    rows.push({
      key: "connection",
      mark: "waiting",
      text: CHIP_TEXT.codeUnfound,
      end: openSettings,
    });
  if (status.codex.present && status.codex.state === "out_of_date")
    rows.push({
      key: "codex",
      mark: "waiting",
      text: CHIP_TEXT.codexOutOfDate,
      end: connectAction(CHIP_TEXT.reconnect, ["codex"]),
    });
  return rows;
}
