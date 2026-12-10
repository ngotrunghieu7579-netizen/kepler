import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useImportStatus, useRefreshSettings, useSummaryModel } from "../../data/queries";
import { ErrorText, formatWhen, plural, Result, Section } from "./Section";
import styles from "./settings.module.css";

/**
 * Claude Code's history: Kepler keeps a copy of every transcript (free, automatic); summarizing the
 * recent backlog waits until the person agrees, as `kepler import` asks in the terminal.
 */
export function ImportSection() {
  const status = useImportStatus();
  const model = useSummaryModel();
  const refresh = useRefreshSettings();
  const scan = useHostMutation("scanNow");
  const backlog = useHostMutation("importBacklog");
  const [asking, setAsking] = useState(false);
  const s = status.data;

  const scanned = scan.data
    ? `Copied ${plural(scan.data.copied, "transcript", "transcripts")}.${
        scan.data.waiting > 0
          ? ` ${plural(scan.data.waiting, "is", "are")} still busy and will be copied later.`
          : ""
      }`
    : "";

  return (
    <Section id="import">
      <p className={styles.lead}>
        Kepler keeps a copy of every Claude Code transcript and checks for new ones every hour.
      </p>
      {s && (
        <dl className={styles.facts}>
          <div>
            <dt>Last checked</dt>
            <dd>{s.lastSweepAt ? formatWhen(s.lastSweepAt) : "Not yet"}</dd>
          </div>
          <div>
            <dt>Sessions</dt>
            <dd>{`${s.sessionsImported.toLocaleString()} sessions imported, ${s.sessionsSummarized.toLocaleString()} summarized`}</dd>
          </div>
        </dl>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.secondary}
          disabled={scan.isPending}
          onClick={() => scan.mutate({}, { onSuccess: () => refresh("importStatus") })}
        >
          {scan.isPending ? "Scanning…" : "Scan now"}
        </button>
      </div>
      <Result>{scanned}</Result>
      <ErrorText
        error={scan.error}
        stillRunning="The scan may still be running. The counts above update when it's done."
      />

      {s && s.backlog > 0 && (
        <div className={styles.block}>
          <p className={styles.text}>
            {`${plural(s.backlog, "finished session", "finished sessions")} from the last 30 days ${s.backlog === 1 ? "has" : "have"} no summary yet.`}
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={controls.secondary}
              disabled={backlog.isPending}
              onClick={() => setAsking(true)}
            >
              {backlog.isPending ? "Queuing summaries…" : "Summarize older sessions"}
            </button>
          </div>
        </div>
      )}
      {s && s.backlog === 0 && !backlog.data && (
        <p className={`${styles.hint} ${styles.block}`}>
          Every finished session from the last 30 days has a summary.
        </p>
      )}
      <Result>
        {backlog.data !== undefined
          ? `Queued ${plural(backlog.data, "summary", "summaries")}. They run one at a time in the background.`
          : ""}
      </Result>
      <ErrorText
        error={backlog.error}
        stillRunning="Queuing older sessions may still be running. The counts above update when it's done."
      />
      {asking && s && (
        <ConfirmDialog
          title={`Summarize ${plural(s.backlog, "older session", "older sessions")}?`}
          confirmLabel="Summarize"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            backlog.mutate({}, { onSettled: () => refresh("importStatus", "jobStatus") });
          }}
        >
          <p>
            {`Claude Code writes them one at a time in the background, on your Claude subscription${model.data ? ` with ${model.data.model}` : ""}. Older sessions are summarized when you open them.`}
          </p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
