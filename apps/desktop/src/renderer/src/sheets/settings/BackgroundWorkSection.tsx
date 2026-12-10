import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useJobStatus, useRefreshSettings } from "../../data/queries";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

/** The job queue: what waits, runs and failed, with Retry failed and Pause. Polled every 5 s. */
export function BackgroundWorkSection() {
  const status = useJobStatus();
  const refresh = useRefreshSettings();
  const retry = useHostMutation("retryFailedJobs");
  const pause = useHostMutation("setSummariesPaused");
  const s = status.data;

  return (
    <Section id="background-work">
      <p className={styles.lead}>
        Copying transcripts, writing summaries and indexing for search run in the background, also
        while this window is closed.
      </p>
      {s && (
        <dl className={styles.facts}>
          <div>
            <dt>Waiting</dt>
            <dd>{s.waiting.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Running</dt>
            <dd>{s.running.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Failed</dt>
            <dd>{s.failed.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Waiting for Claude</dt>
            <dd>{s.waitingForClaude.toLocaleString()}</dd>
          </div>
        </dl>
      )}
      {s?.paused && (
        <p className={`${styles.text} ${styles.block}`}>
          Summaries are paused. Copying transcripts and search indexing go on.
        </p>
      )}
      {s && (
        <div className={styles.actions}>
          {/* Retry also wakes summaries that wait for Claude, so it stays on while any do. */}
          <button
            type="button"
            className={controls.secondary}
            disabled={retry.isPending || (s.failed === 0 && s.waitingForClaude === 0)}
            onClick={() => retry.mutate({}, { onSuccess: () => refresh("jobStatus") })}
          >
            Retry failed
          </button>
          <button
            type="button"
            className={controls.button}
            disabled={pause.isPending}
            onClick={() =>
              pause.mutate({ paused: !s.paused }, { onSuccess: () => refresh("jobStatus") })
            }
          >
            {s.paused ? "Resume summaries" : "Pause summaries"}
          </button>
        </div>
      )}
      <ErrorText error={retry.error ?? pause.error ?? status.error} />
    </Section>
  );
}
