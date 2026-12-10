import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useModelStatus, useRefreshSettings } from "../../data/queries";
import { ErrorText, Result, Section } from "./Section";
import styles from "./settings.module.css";

const STATE = {
  ok: "The model is downloaded.",
  missing: "The model isn't downloaded",
  corrupt: "The model on disk is damaged: a file is cut short or changed",
} as const;

/**
 * The local model that finds memories by meaning. Without it search still finds words, and new
 * memories wait in the queue for their meaning-vectors. Downloading asks nothing more: the button
 * says what goes where, and the download is logged under "What leaves this PC".
 *
 * `bare` shows it inside first-run setup, under that screen's own heading.
 */
export function SearchModelSection({ bare = false }: { bare?: boolean }) {
  const status = useModelStatus();
  const refresh = useRefreshSettings();
  const download = useHostMutation("downloadModel");
  const health = download.data ?? status.data;

  return (
    <Section id="search-model" bare={bare}>
      <p className={styles.lead}>
        Kepler finds memories by meaning with a small model that runs on this PC. Without it, search
        only matches words, and new memories wait in Background work.
      </p>
      {health && (
        <p className={`${styles.text} ${styles.block}`}>
          {STATE[health]}
          {health !== "ok" && ". The download is about 130 MB, from Hugging Face."}
        </p>
      )}
      {health && health !== "ok" && (
        <div className={styles.actions}>
          <button
            type="button"
            className={controls.primary}
            disabled={download.isPending}
            onClick={() =>
              download.mutate(
                {},
                { onSettled: () => refresh("modelStatus", "jobStatus", "outbound") },
              )
            }
          >
            {download.isPending
              ? "Downloading…"
              : health === "corrupt"
                ? "Download again"
                : "Download model"}
          </button>
        </div>
      )}
      {download.isSuccess && <Result>Downloaded. Waiting memories are being indexed now.</Result>}
      <ErrorText
        error={download.error ?? status.error}
        stillRunning="The download is taking a while. It goes on in the background: check back here later."
      />
    </Section>
  );
}
