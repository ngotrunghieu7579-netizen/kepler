import { useEffect, useRef } from "react";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useHostMutation } from "../../data/mutations";
import { useModelDownloadProgress, useModelStatus, useRefreshSettings } from "../../data/queries";
import { ErrorText, Result, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { SEARCH_MODEL_COPY } from "./settings-copy";

const MB = 1024 * 1024;

/** "40 MB of 120 MB", or a plain line before the first file reports its size. */
function progressLine(loaded: number, total: number): string {
  if (total <= 0) return SEARCH_MODEL_COPY.starting;
  return SEARCH_MODEL_COPY.progress(Math.floor(loaded / MB), Math.ceil(total / MB));
}

/**
 * The local model that finds memories by meaning. Without it search still finds words, and new
 * memories wait in the queue for their meaning-vectors. Downloading asks nothing more: the button
 * says what goes where, and the download is logged under "What leaves this PC". There is nothing
 * to choose between: one model, downloaded or not, so no More options here.
 *
 * The download runs in the host, so leaving this page doesn't stop it: coming back shows how far
 * it is from the host's own count (G-18), with Cancel. Every failure is one sentence (G-20).
 *
 * `bare` shows it inside first-run setup, under that screen's own heading.
 */
export function SearchModelSection({ bare = false }: { bare?: boolean }) {
  const status = useModelStatus();
  const refresh = useRefreshSettings();
  const download = useHostMutation("downloadModel");
  const cancel = useHostMutation("cancelModelDownload");
  const progress = useModelDownloadProgress(download.isPending);
  const running = download.isPending || progress.data?.running === true;
  const health = download.data ?? status.data;
  // Download gives way to the progress line, and Cancel to the state line: focus goes to that
  // line, never <body> (B-I1).
  const keep = useKeepFocus<HTMLParagraphElement>();

  // A download started before this page opened ends without this page's mutation: look again.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) refresh("modelStatus", "jobStatus", "outbound");
    wasRunning.current = running;
  }, [running, refresh]);

  // The one line under the title says what is going on; the one control beside it is what to do.
  // Download, Cancel and the state line are keyed apart, so Download is never reused as Cancel
  // under a second Enter.
  let line: string | null = null;
  if (running) {
    line = `${progressLine(progress.data?.loaded ?? 0, progress.data?.total ?? 0)} ${SEARCH_MODEL_COPY.canLeave}`;
  } else if (status.isPending && !health) {
    line = SEARCH_MODEL_COPY.checking;
  } else if (health) {
    line = SEARCH_MODEL_COPY.state[health] + (health !== "ok" ? SEARCH_MODEL_COPY.size : "");
  }

  return (
    <Section
      id="search-model"
      description="Find memories even when the words in your search differ from the saved text. Keyword search works without the model."
      bare={bare}
      onFocus={keep.onFocus}
    >
      <Rows>
        <SettingRow
          title={SEARCH_MODEL_COPY.title}
          help={line ?? ""}
          helpProps={{
            ref: keep.holder,
            tabIndex: -1,
            role: running || status.isPending ? "status" : undefined,
            className: styles.holder,
          }}
        >
          {running ? (
            <button
              key="running"
              type="button"
              className={controls.secondary}
              aria-disabled={cancel.isPending ? "true" : undefined}
              onClick={() => {
                if (!cancel.isPending) cancel.mutate({});
              }}
            >
              Cancel
            </button>
          ) : (
            health &&
            health !== "ok" && (
              <button
                key="idle"
                type="button"
                className={controls.primary}
                onClick={() =>
                  download.mutate(
                    {},
                    { onSettled: () => refresh("modelStatus", "jobStatus", "outbound") },
                  )
                }
              >
                {download.isError
                  ? "Try again"
                  : health === "corrupt"
                    ? "Download again"
                    : "Download model"}
              </button>
            )
          )}
        </SettingRow>
      </Rows>
      {!bare && (
        <p className={styles.text}>The model downloads from Hugging Face. Searches run locally.</p>
      )}
      <Result>{download.isSuccess ? SEARCH_MODEL_COPY.done : ""}</Result>
      <ErrorText
        error={running ? null : (download.error ?? status.error ?? cancel.error)}
        stillRunning={SEARCH_MODEL_COPY.stillRunning}
      />
    </Section>
  );
}
