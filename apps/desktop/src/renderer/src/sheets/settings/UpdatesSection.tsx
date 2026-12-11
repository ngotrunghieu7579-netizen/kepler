import { useState } from "react";
import { describeUpdate } from "../../../../shared/updates";
import controls from "../../components/controls.module.css";
import { useUpdates } from "../../updates/useUpdates";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

/**
 * Updates: one button. Check for updates, or Restart to update once a version is ready. The line
 * under it answers the check in words (state is never colour alone), and only once there is
 * something to say.
 */
export function UpdatesSection() {
  const { snapshot, check, restart, download } = useUpdates();
  const [error, setError] = useState<unknown>(null);
  const status = snapshot?.state.status;
  const busy = status === "checking" || status === "downloading" || status === "restarting";

  return (
    <Section id="updates">
      {snapshot && status !== "unavailable" && (
        <div className={styles.actions}>
          {status === "available" ? (
            <button
              type="button"
              className={controls.primary}
              onClick={() => {
                setError(null);
                download().catch(setError);
              }}
            >
              Download
            </button>
          ) : status === "ready" ? (
            <button
              type="button"
              className={controls.primary}
              onClick={() => {
                setError(null);
                restart().catch(setError);
              }}
            >
              Restart to update
            </button>
          ) : (
            <button
              type="button"
              className={controls.secondary}
              disabled={busy}
              onClick={() => {
                setError(null);
                check().catch(setError);
              }}
            >
              Check for updates
            </button>
          )}
        </div>
      )}
      {snapshot && status !== "idle" && (
        <p className={styles.result} role="status">
          {describeUpdate(snapshot)}
        </p>
      )}
      <ErrorText error={error} />
    </Section>
  );
}
