import { useMemo, useState } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon, UpdateIcon } from "../components/icons";
import { useLinger } from "../shell/useLinger";
import styles from "./UpdateNotice.module.css";
import { useUpdates } from "./useUpdates";

/** How long the notice takes to fade away (--dur-fast). */
const LEAVE_MS = 160;

interface Shown {
  version: string;
  restarting: boolean;
}

/**
 * The calm notice that a new version has downloaded: "Kepler X is ready. Restart to update", with
 * Restart and Dismiss. It never installs by itself (the installer is unsigned): only Restart does.
 * Dismissed, it stays away for that version; Settings → About still offers the restart. It sits at
 * the bottom left, clear of the dock in the middle and the reading panel on the right, and stays
 * until it is answered. The live region is always in the page so screen readers hear it arrive.
 */
export function UpdateNotice() {
  const { snapshot, restart, dismiss } = useUpdates();
  const [error, setError] = useState<string | null>(null);
  const state = snapshot?.state;

  // Kept by value: useLinger compares by identity, so a fresh object each render would loop.
  const readyVersion =
    state?.status === "ready" && snapshot?.dismissed !== state.version ? state.version : null;
  const restartingVersion = state?.status === "restarting" ? state.version : null;
  const current = useMemo<Shown | null>(() => {
    if (restartingVersion) return { version: restartingVersion, restarting: true };
    if (readyVersion) return { version: readyVersion, restarting: false };
    return null;
  }, [readyVersion, restartingVersion]);

  const shown = useLinger(current, LEAVE_MS);
  const leaving = current === null;

  return (
    <div role="status" aria-label="Update" className={styles.region}>
      {shown && (
        <div
          className={styles.notice}
          data-leaving={leaving ? "" : undefined}
          inert={leaving || shown.restarting}
        >
          <span className={styles.icon}>
            <UpdateIcon />
          </span>
          <p className={styles.text}>
            {shown.restarting ? (
              <>
                Restarting to install Kepler <span className={styles.version}>{shown.version}</span>
                …
              </>
            ) : (
              <>
                Kepler <span className={styles.version}>{shown.version}</span> is ready. Restart to
                update
              </>
            )}
          </p>
          {!shown.restarting && (
            <>
              <button
                type="button"
                className={controls.primary}
                onClick={() => {
                  setError(null);
                  restart().catch((e: unknown) =>
                    setError(e instanceof Error ? e.message : String(e)),
                  );
                }}
              >
                Restart
              </button>
              <button
                type="button"
                className={controls.icon}
                aria-label="Dismiss the update notice"
                title="Dismiss. Settings → About still has it."
                onClick={dismiss}
              >
                <ClearIcon />
              </button>
            </>
          )}
        </div>
      )}
      {error && <p className={styles.error}>{`Couldn't restart. ${error}`}</p>}
    </div>
  );
}
