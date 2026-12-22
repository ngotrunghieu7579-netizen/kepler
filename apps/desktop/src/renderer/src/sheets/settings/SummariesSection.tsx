import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useHostMutation, useLongCall } from "../../data/mutations";
import {
  useAiSettings,
  useJobStatus,
  useRefreshSettings,
  useSummaryCoverage,
} from "../../data/queries";
import { useLocate } from "./AgentsSection";
import {
  ErrorText,
  formatWhen,
  MoreOptions,
  plural,
  ReadError,
  Result,
  Rows,
  Section,
  SettingRow,
} from "./Section";
import styles from "./settings.module.css";
import { aiName, aiProblem, SUMMARIES_COPY, summarizeNote } from "./settings-copy";

/**
 * How many finished sessions have a summary, a button for those that need one, and whether the AI
 * is ready to write them. The provider and model are chosen under AI. Showing Memento where Claude
 * Code is, for when it can't find it, sits under More options.
 */
export function SummariesSection() {
  const ai = useAiSettings();
  const coverage = useSummaryCoverage();
  const status = useJobStatus();
  const refresh = useRefreshSettings();
  // A long call lives in the query client: leaving the page and coming back keeps it (G-18).
  const all = useLongCall("summarizeAll", () => refresh("summaryCoverage", "jobStatus"));
  const retry = useHostMutation("retryFailedJobs");
  const { locate, error: locateError } = useLocate();
  const [asking, setAsking] = useState(false);
  // The button goes once everything is queued: focus moves to the answer, never <body>.
  const keep = useKeepFocus<HTMLParagraphElement>();

  const c = coverage.data;
  const needing = c ? c.missing + c.failed : 0;
  const waiting = status.data?.waitingForClaude ?? 0;
  const name = ai.data
    ? (ai.data.providers.find((p) => p.id === ai.data.provider)?.name ?? ai.data.provider)
    : "the AI";
  const why = ai.data?.notReady
    ? aiProblem(
        ai.data.notReady.why,
        name,
        ai.data.notReady.why === "limited" ? formatWhen(ai.data.notReady.until) : undefined,
      )
    : "Check the settings under AI.";

  const headline = !c
    ? "…"
    : c.total === 0
      ? "No sessions need a summary yet"
      : c.summarized === c.total
        ? c.total === 1
          ? "1 session summarized"
          : `All ${c.total.toLocaleString()} sessions summarized`
        : `${c.summarized.toLocaleString()} of ${c.total.toLocaleString()} summarized`;
  const rest = c
    ? [
        c.waiting > 0 && `${c.waiting.toLocaleString()} waiting`,
        c.failed > 0 && `${c.failed.toLocaleString()} failed`,
        c.missing > 0 && `${c.missing.toLocaleString()} not yet`,
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  const unneeded = c
    ? [
        c.empty > 0 && `${c.empty.toLocaleString()} without messages`,
        c.subagents > 0 && `${c.subagents.toLocaleString()} run by other sessions`,
      ]
        .filter(Boolean)
        .join(" and ")
    : "";

  return (
    <Section
      id="summaries"
      description="Memento summarizes finished sessions in the background with the model chosen under AI."
      onFocus={keep.onFocus}
    >
      <Rows>
        <SettingRow title={headline} help={rest || undefined} />
        {needing > 0 && (
          <SettingRow
            title="Sessions without a summary"
            help={`${plural(needing, "session", "sessions")}. Uses ${ai.data ? aiName(ai.data) : "the chosen AI"}.`}
          >
            <button
              type="button"
              className={controls.secondary}
              aria-disabled={all.isPending || undefined}
              onClick={() => {
                if (!all.isPending) setAsking(true);
              }}
            >
              {all.isPending ? "Queuing…" : "Summarize all"}
            </button>
          </SettingRow>
        )}
        {waiting > 0 && (
          <SettingRow
            title="Waiting for the AI"
            hint={SUMMARIES_COPY.waitingHint}
            // As the back end does (B-M2): a summary that finds the AI not ready waits, then is
            // tried again by itself; Retry ends the wait now.
            help={SUMMARIES_COPY.waiting(plural(waiting, "session is", "sessions are"), why)}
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
      {unneeded && <p className={styles.hint}>{`${unneeded} don't need one.`}</p>}
      <Result ref={keep.holder}>
        {all.data !== undefined ? `Queued ${plural(all.data, "summary", "summaries")}.` : ""}
      </Result>
      <ErrorText
        error={all.error}
        stillRunning="Queuing may still be running. The counts update when it's done."
      />
      <ErrorText error={retry.error} />
      <ReadError what="the summary settings" queries={[coverage, status]} />

      <MoreOptions help="Choose where Memento looks for Claude Code.">
        <SettingRow title={SUMMARIES_COPY.locateTitle}>
          <button type="button" className={controls.secondary} onClick={locate}>
            {SUMMARIES_COPY.locateButton}
          </button>
        </SettingRow>
      </MoreOptions>
      <ErrorText error={locateError} />
      {asking && needing > 0 && (
        <ConfirmDialog
          title={`Summarize ${plural(needing, "session", "sessions")}?`}
          confirmLabel="Summarize"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            all.mutate({});
          }}
        >
          <p>{summarizeNote(ai.data)}</p>
        </ConfirmDialog>
      )}
    </Section>
  );
}
