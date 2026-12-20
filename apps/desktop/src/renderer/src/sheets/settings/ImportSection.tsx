import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useLongCall } from "../../data/mutations";
import { useImportStatus, useRefreshSettings, useSummaryModel } from "../../data/queries";
import {
  ErrorText,
  formatWhen,
  plural,
  ReadError,
  Result,
  Rows,
  Section,
  SettingRow,
} from "./Section";
import styles from "./settings.module.css";
import { IMPORT_COPY, modelName } from "./settings-copy";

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
    <Section
      id="import"
      description="Scan local Claude Code history for previous sessions. You can choose whether to summarize older sessions after the scan."
      onFocus={keep.onFocus}
    >
      <ReadError what="the import status" queries={[status]} />
      {status.isPending && (
        <p className={`${styles.hint} ${styles.block}`} role="status">
          Checking…
        </p>
      )}
      {/* The copy's state as rows: Scan now beside the time it changes, the counts, and the
          summaries' state as the last row. */}
      <Rows>
        <SettingRow
          title="Last checked"
          help={s ? (s.lastSweepAt ? formatWhen(s.lastSweepAt) : "Not yet") : "…"}
        >
          <button
            type="button"
            className={controls.secondary}
            aria-disabled={scan.isPending || undefined}
            onClick={() => {
              if (!scan.isPending) scan.mutate({});
            }}
          >
            {scan.isPending ? "Scanning…" : "Scan now"}
          </button>
        </SettingRow>
      </Rows>
      <h3 className={styles.subheading}>Session history</h3>
      <Rows>
        <SettingRow title="Sessions imported">
          <span className={styles.rowNumber}>{s ? s.sessionsImported.toLocaleString() : "…"}</span>
        </SettingRow>
        <SettingRow title="Summarized">
          <span className={styles.rowNumber}>
            {s ? s.sessionsSummarized.toLocaleString() : "…"}
          </span>
        </SettingRow>
        {s && s.backlog > 0 && (
          <SettingRow
            title={IMPORT_COPY.backlogTitle}
            help={IMPORT_COPY.backlog(plural(s.backlog, "session", "sessions"))}
          >
            <button
              type="button"
              className={controls.secondary}
              aria-disabled={backlog.isPending || undefined}
              onClick={() => {
                if (!backlog.isPending) setAsking(true);
              }}
            >
              {backlog.isPending ? "Queuing summaries…" : "Summarize older sessions"}
            </button>
          </SettingRow>
        )}
        {s && s.backlog === 0 && !backlog.data && (
          <SettingRow
            title={IMPORT_COPY.backlogTitle}
            help={
              <>
                <span className={styles.doneDot} aria-hidden="true" /> {IMPORT_COPY.allDone}
              </>
            }
          />
        )}
      </Rows>
      <Result>{scanned}</Result>
      <ErrorText
        error={scan.error}
        stillRunning="The scan may still be running. The counts above update when it's done."
      />
      <Result ref={keep.holder}>
        {backlog.data !== undefined
          ? `Queued ${plural(backlog.data, "summary", "summaries")}.`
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
            {`Claude Code writes them one at a time in the background, on your Claude subscription${model.data ? ` with ${modelName(model.data.model)}` : ""}. Older sessions are summarized when you open them.`}
          </p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
