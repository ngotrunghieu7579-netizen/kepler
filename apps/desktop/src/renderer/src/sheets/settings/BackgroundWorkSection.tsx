import controls from "../../components/controls.module.css";
import { ActivityIcon, ClockIcon, FailedIcon, WaitingIcon } from "../../components/icons";
import { useHostMutation } from "../../data/mutations";
import { useJobStatus, useRefreshSettings } from "../../data/queries";
import { ErrorText, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { BACKGROUND_COPY } from "./settings-copy";

/** The job queue: what waits, runs and failed, with Retry failed and Pause. Polled every 5 s. */
export function BackgroundWorkSection() {
  const status = useJobStatus();
  const refresh = useRefreshSettings();
  const retry = useHostMutation("retryFailedJobs");
  const pause = useHostMutation("setSummariesPaused");
  const s = status.data;
  const icons = {
    waiting: <ClockIcon />,
    running: <ActivityIcon />,
    failed: <FailedIcon />,
    waitingForClaude: <WaitingIcon />,
  };

  return (
    <Section
      id="background-work"
      description="Track jobs in the queue, retry failures or pause new summaries."
    >
      {s && (
        <Rows>
          {BACKGROUND_COPY.counts.map(({ key, title, hint }) => (
            <SettingRow key={key} icon={icons[key]} title={title} hint={hint}>
              <span className={styles.rowNumber}>{s[key].toLocaleString()}</span>
            </SettingRow>
          ))}
        </Rows>
      )}
      {s && s.failed > 0 && (s.failedReasons ?? []).length > 0 && (
        <div className={styles.block}>
          <p className={styles.text}>{BACKGROUND_COPY.whyFailed}</p>
          <ul className={styles.list}>
            {(s.failedReasons ?? []).map((r) => (
              <li key={r.reason}>
                <span className={styles.what}>
                  {r.reason}
                  {r.count > 1 && <span className={styles.size}>{` ${r.count} jobs`}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s && <h3 className={styles.subheading}>Queue controls</h3>}
      {s && (
        <Rows>
          {/* Retry also wakes summaries that wait for Claude, so it stays on while any do. */}
          <SettingRow title={BACKGROUND_COPY.retryTitle} help={BACKGROUND_COPY.retryHint}>
            <button
              type="button"
              className={controls.secondary}
              aria-disabled={
                retry.isPending || (s.failed === 0 && s.waitingForClaude === 0) || undefined
              }
              onClick={() => {
                if (retry.isPending || (s.failed === 0 && s.waitingForClaude === 0)) return;
                retry.mutate({}, { onSuccess: () => refresh("jobStatus") });
              }}
            >
              Retry failed
            </button>
          </SettingRow>
          <SettingRow
            title="Summaries"
            hint={BACKGROUND_COPY.runningHint}
            help={s.paused ? BACKGROUND_COPY.pausedHelp : BACKGROUND_COPY.runningHint}
          >
            <button
              type="button"
              className={controls.secondary}
              aria-disabled={pause.isPending || undefined}
              onClick={() => {
                if (pause.isPending) return;
                pause.mutate({ paused: !s.paused }, { onSuccess: () => refresh("jobStatus") });
              }}
            >
              {s.paused ? "Resume summaries" : "Pause summaries"}
            </button>
          </SettingRow>
        </Rows>
      )}
      <ErrorText error={retry.error ?? pause.error ?? status.error} />
    </Section>
  );
}
