import { useId } from "react";
import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useJobStatus, useRefreshSettings, useSummaryModel } from "../../data/queries";
import { useLocate } from "./AgentsSection";
import { ErrorText, MoreOptions, plural, ReadError, Rows, Section, SettingRow } from "./Section";
import { modelName, SUMMARIES_COPY } from "./settings-copy";

/**
 * Which model writes the summaries, and whether Claude is ready to. Summaries run through Claude
 * Code on the person's own subscription, so there is no key to enter. A model set by hand in the
 * settings file is shown as it is and only replaced when another is chosen. Showing Kepler where
 * Claude Code is, for when it can't find it, sits under More options.
 */
export function SummariesSection() {
  const modelId = useId();
  const model = useSummaryModel();
  const status = useJobStatus();
  const refresh = useRefreshSettings();
  const setModel = useHostMutation("setSummaryModel");
  const retry = useHostMutation("retryFailedJobs");
  const { locate, error: locateError } = useLocate();

  const current = model.data?.model;
  const choices: readonly string[] = model.data?.choices ?? [];
  const handSet = current !== undefined && !choices.includes(current);
  const waiting = status.data?.waitingForClaude ?? 0;

  return (
    <Section
      id="summaries"
      description="Memento uses Claude Code on your subscription to summarize sessions in the background."
    >
      <Rows>
        <SettingRow title="Model" titleFor={modelId} help={SUMMARIES_COPY.modelHint}>
          <select
            id={modelId}
            className={controls.select}
            value={current ?? ""}
            disabled={!model.data}
            // While it saves the select stays focusable (aria-disabled, never disabled) and
            // ignores a change, so focus is not dropped to <body>.
            aria-disabled={setModel.isPending || undefined}
            onChange={(event) => {
              if (setModel.isPending) return;
              setModel.mutate(
                { model: event.target.value as "haiku" | "sonnet" },
                { onSuccess: () => refresh("summaryModel") },
              );
            }}
          >
            {handSet && (
              <option value={current}>{`${current} (${SUMMARIES_COPY.setByHand})`}</option>
            )}
            {choices.map((c) => (
              <option key={c} value={c}>
                {modelName(c)}
              </option>
            ))}
          </select>
        </SettingRow>
        {waiting > 0 && (
          <SettingRow
            title="Waiting for Claude"
            hint={SUMMARIES_COPY.waitingHint}
            // As the back end does (B-M2): a summary that finds Claude not ready waits (a few
            // minutes offline, until the limit resets, up to six hours signed out), then Kepler
            // tries again by itself; Retry ends the wait now.
            help={SUMMARIES_COPY.waiting(plural(waiting, "session is", "sessions are"))}
          >
            <button
              type="button"
              className={controls.secondary}
              aria-disabled={retry.isPending || undefined}
              onClick={() => {
                if (retry.isPending) return;
                retry.mutate({}, { onSuccess: () => refresh("jobStatus") });
              }}
            >
              Retry
            </button>
          </SettingRow>
        )}
      </Rows>
      <ErrorText error={setModel.error ?? retry.error} />
      <ReadError what="the summary settings" queries={[model, status]} />

      <MoreOptions help="Choose where Memento looks for Claude Code.">
        <SettingRow title={SUMMARIES_COPY.locateTitle}>
          <button type="button" className={controls.secondary} onClick={locate}>
            {SUMMARIES_COPY.locateButton}
          </button>
        </SettingRow>
      </MoreOptions>
      <ErrorText error={locateError} />
    </Section>
  );
}
