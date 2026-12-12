import { useEffect, useId, useState } from "react";
import { describeUpdate } from "../../../../shared/updates";
import controls from "../../components/controls.module.css";
import { useUpdates } from "../../updates/useUpdates";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

/**
 * Updates: one button. Check for updates, or Restart to update once a version is ready. The line
 * under it answers the check in words (state is never colour alone), and only once there is
 * something to say. Below it, the opt-in anonymous usage count (main/usage-ping.ts).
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
      <UsageCountRow />
    </Section>
  );
}

/** "Share an anonymous daily usage count": off until the person turns it on. */
function UsageCountRow() {
  const id = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const bridge = typeof window === "undefined" ? undefined : window.kepler;
  const get = bridge?.getUsagePing;
  const set = bridge?.setUsagePing;

  useEffect(() => {
    if (!get) return;
    let live = true;
    get()
      .then((value) => {
        if (live) setEnabled(value === true);
      })
      .catch(setError);
    return () => {
      live = false;
    };
  }, [get]);

  if (!get || !set) return null;

  const change = (value: boolean) => {
    setError(null);
    setSaving(true);
    set(value)
      .then(() => setEnabled(value))
      .catch(setError)
      .finally(() => setSaving(false));
  };

  return (
    <>
      {enabled !== null && (
        <div className={`${styles.rows} ${styles.usageCount}`}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <label className={styles.rowLabel} htmlFor={id}>
                Share an anonymous daily usage count
              </label>
              <p id={`${id}-help`} className={styles.rowHelp}>
                Once a day, sends only the app version and Windows/Mac, so we can count active
                users. No ID, nothing about you.
              </p>
            </div>
            <input
              id={id}
              type="checkbox"
              className={styles.check}
              aria-describedby={`${id}-help`}
              checked={enabled}
              disabled={saving}
              onChange={(event) => change(event.target.checked)}
            />
          </div>
        </div>
      )}
      <ErrorText error={error} />
    </>
  );
}
