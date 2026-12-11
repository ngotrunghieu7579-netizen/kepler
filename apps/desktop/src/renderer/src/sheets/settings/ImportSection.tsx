import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useLongCall } from "../../data/mutations";
import { useImportStatus, useRefreshSettings, useSummaryModel } from "../../data/queries";
import { ErrorText, formatWhen, plural, ReadError, Result, Section } from "./Section";
import styles from "./settings.module.css";

/**
 * Claude Code's history: Kepler keeps a copy of every transcript (free, automatic); summarizing the
 * recent backlog waits until the person agrees, as `kepler import` asks in the terminal.
 */
export function ImportSection() {
  const status = useImportStatus();
  const model = useSummaryModel();
  const refresh = useRefreshSettings();
  // Long calls live in the query client: leaving this page and coming back keeps them (G-18).
  const scan = useLongCall("scanNow", () => refresh("importStatus"));
  const backlog = useLongCall("importBacklog", () => refresh("importStatus", "jobStatus"));
  const [asking, setAsking] = useState(false);
  const s = status.data;
  // Once the backlog is queued its footer goes away, button and all: focus goes to the queued
  // line, never <body> (B-I1).
  const keep = useKeepFocus<HTMLParagraphElement>();

  const scanned = scan.data
    ? `Copied ${plural(scan.data.copied, "transcript", "transcripts")}.${
        scan.data.waiting > 0
          ? ` ${plural(scan.data.waiting, "is", "are")} still busy and will be copied later.`
          : ""
      }`
    : "";

  return (
    <Section id="import" onFocus={keep.onFocus}>
      <p className={styles.lead}>
        Kepler keeps a copy of every Claude Code transcript. It looks for new ones when a session
        ends, and at most every 15 minutes while background work runs. Scan now looks at once.
      </p>
      <ReadError what="the import status" queries={[status]} />
      {status.isPending && (
        <p className={`${styles.hint} ${styles.block}`} role="status">
          Checking…
        </p>
      )}
      {/* One panel: the copy's state as label and value rows, Scan now beside the time it
          changes, and the summaries' state as the footer. */}
      <div className={styles.panel}>
        <dl className={styles.panelList}>
          <div className={styles.panelRow}>
            <dt>Last checked</dt>
            <dd>{s ? (s.lastSweepAt ? formatWhen(s.lastSweepAt) : "Not yet") : "…"}</dd>
            <button
              type="button"
              className={controls.secondary}
              disabled={scan.isPending}
              onClick={() => scan.mutate({})}
            >
              {scan.isPending ? "Scanning…" : "Scan now"}
            </button>
          </div>
          <div className={styles.panelRow}>
            <dt>Sessions imported</dt>
            <dd className={styles.panelNumber}>{s ? s.sessionsImported.toLocaleString() : "…"}</dd>
          </div>
          <div className={styles.panelRow}>
            <dt>Summarized</dt>
            <dd className={styles.panelNumber}>
              {s ? s.sessionsSummarized.toLocaleString() : "…"}
            </dd>
          </div>
        </dl>
        {s && s.backlog > 0 && (
          <div className={styles.panelFoot}>
            <p>
              {`${plural(s.backlog, "finished session", "finished sessions")} from the last 30 days ${s.backlog === 1 ? "has" : "have"} no summary yet.`}
            </p>
            <button
              type="button"
              className={controls.secondary}
              disabled={backlog.isPending}
              onClick={() => setAsking(true)}
            >
              {backlog.isPending ? "Queuing summaries…" : "Summarize older sessions"}
            </button>
          </div>
        )}
        {s && s.backlog === 0 && !backlog.data && (
          <div className={styles.panelFoot}>
            <p>
              <span className={styles.doneDot} aria-hidden="true" />
              Every finished session from the last 30 days has a summary.
            </p>
          </div>
        )}
      </div>
      <Result>{scanned}</Result>
      <ErrorText
        error={scan.error}
        stillRunning="The scan may still be running. The counts above update when it's done."
      />
      <Result ref={keep.holder}>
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
            backlog.mutate({});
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
