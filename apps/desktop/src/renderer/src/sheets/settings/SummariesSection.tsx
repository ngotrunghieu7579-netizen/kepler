import { useId } from "react";
import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useJobStatus, useRefreshSettings, useSummaryModel } from "../../data/queries";
import { ErrorText, plural, ReadError, Section } from "./Section";
import styles from "./settings.module.css";

/**
 * Which model writes the summaries, and whether Claude is ready to. Summaries run through Claude
 * Code on the person's own subscription, so there is no key to enter. A model set by hand in
 * config.json is shown as it is and only replaced when another is chosen.
 */
export function SummariesSection() {
  const modelId = useId();
  const model = useSummaryModel();
  const status = useJobStatus();
  const refresh = useRefreshSettings();
  const setModel = useHostMutation("setSummaryModel");
  const retry = useHostMutation("retryFailedJobs");

  const current = model.data?.model;
  const choices: readonly string[] = model.data?.choices ?? [];
  const handSet = current !== undefined && !choices.includes(current);
  const waiting = status.data?.waitingForClaude ?? 0;

  return (
    <Section id="summaries">
      <p className={styles.lead}>
        When a Claude Code session ends, Claude Code writes its summary on your Claude subscription,
        one session at a time in the background. There is no key to enter.
      </p>
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <label className={styles.rowLabel} htmlFor={modelId}>
              Model
            </label>
            <p className={styles.rowHelp}>
              Haiku is quick and light on your usage. Sonnet writes fuller summaries.
            </p>
          </div>
          <select
            id={modelId}
            className={controls.select}
            value={current ?? ""}
            disabled={!model.data || setModel.isPending}
            onChange={(event) =>
              setModel.mutate(
                { model: event.target.value as "haiku" | "sonnet" },
                { onSuccess: () => refresh("summaryModel") },
              )
            }
          >
            {handSet && <option value={current}>{`${current} (set in config.json)`}</option>}
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>
      <ErrorText error={setModel.error} />
      <ReadError what="the summary settings" queries={[model, status]} />

      {waiting > 0 && (
        <>
          <p className={`${styles.notice} ${styles.block}`}>
            {/* As the back end does (B-M2): a summary that finds Claude not ready waits (a few
                minutes offline, until the limit resets, up to six hours signed out), then Kepler
                tries again by itself; Retry ends the wait now. */}
            {`${plural(waiting, "session is", "sessions are")} waiting for Claude. Claude Code may be signed out or not found, or your usage limit was reached. Kepler tries again by itself later, within a few hours. To start them now, sign in to Claude Code, then choose Retry.`}
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={controls.secondary}
              disabled={retry.isPending}
              onClick={() => retry.mutate({}, { onSuccess: () => refresh("jobStatus") })}
            >
              Retry
            </button>
          </div>
          <ErrorText error={retry.error} />
        </>
      )}
    </Section>
  );
}
