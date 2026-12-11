import { Fragment, useEffect, useRef } from "react";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { useHostMutation } from "../../data/mutations";
import { useModelDownloadProgress, useModelStatus, useRefreshSettings } from "../../data/queries";
import { ErrorText, Result, Section } from "./Section";
import styles from "./settings.module.css";

const STATE = {
  ok: "The model is downloaded.",
  missing: "The model isn't downloaded",
  corrupt: "The model on disk is damaged: a file is cut short or changed",
} as const;

const MB = 1024 * 1024;

/** "40 MB of 120 MB", or a plain line before the first file reports its size. */
function progressLine(loaded: number, total: number): string {
  if (total <= 0) return "Starting the download…";
  return `Downloading: ${Math.floor(loaded / MB)} MB of ${Math.ceil(total / MB)} MB.`;
}

/**
 * The local model that finds memories by meaning. Without it search still finds words, and new
 * memories wait in the queue for their meaning-vectors. Downloading asks nothing more: the button
 * says what goes where, and the download is logged under "What leaves this PC".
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

  return (
    <Section id="search-model" bare={bare} onFocus={keep.onFocus}>
      <p className={styles.lead}>
        Kepler finds memories by meaning with a small model that runs on this PC. Without it, search
        only matches words, and new memories wait in Background work.
      </p>
      {status.isPending && !running && (
        <p
          ref={keep.holder}
          className={`${styles.text} ${styles.block} ${styles.holder}`}
          role="status"
          tabIndex={-1}
        >
          Checking the model…
        </p>
      )}
      {/* Keyed apart, so Download is never reused as Cancel under a second Enter. */}
      {running ? (
        <Fragment key="running">
          <p
            ref={keep.holder}
            className={`${styles.text} ${styles.block} ${styles.holder}`}
            role="status"
            tabIndex={-1}
          >
            {progressLine(progress.data?.loaded ?? 0, progress.data?.total ?? 0)} You can leave this
            page; it goes on.
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={controls.button}
              disabled={cancel.isPending}
              onClick={() => cancel.mutate({})}
            >
              Cancel
            </button>
          </div>
        </Fragment>
      ) : (
        <Fragment key="idle">
          {health && (
            <p
              ref={keep.holder}
              className={`${styles.text} ${styles.block} ${styles.holder}`}
              tabIndex={-1}
            >
              {STATE[health]}
              {health !== "ok" && ". The download is about 130 MB, from Hugging Face."}
            </p>
          )}
          {health && health !== "ok" && (
            <div className={styles.actions}>
              <button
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
            </div>
          )}
        </Fragment>
      )}
      {download.isSuccess && <Result>Downloaded. Waiting memories are being indexed now.</Result>}
      <ErrorText
        error={running ? null : (download.error ?? status.error ?? cancel.error)}
        stillRunning="The download is taking a while. It goes on in the background: check back here later."
      />
    </Section>
  );
}
