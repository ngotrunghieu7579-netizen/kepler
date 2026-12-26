import { useMemo, useState } from "react";
import { noticeVisible } from "../../../shared/updates";
import controls from "../components/controls.module.css";
import { GlassPanel } from "../components/GlassPanel";
import { ClearIcon, UpdateIcon } from "../components/icons";
import { useLinger } from "../shell/useLinger";
import styles from "./UpdateNotice.module.css";
import { useUpdates } from "./useUpdates";

/** How long the notice takes to fade away (--dur-fast). */
const LEAVE_MS = 160;

interface Shown {
  version: string;
  /** `found`: a Mac, where Kepler only says so and Download opens the release page. */
  stage: "available" | "found" | "ready" | "restarting";
  percent: number;
}

/**
 * The update pop-up, at the bottom left, clear of the toast in the middle and the reading panel on
 * the right. It comes up as soon as a new version is found ("Kepler X is available. Downloading…"),
 * then says "Kepler X is ready. Restart to update" with Restart. It never installs by itself (the
 * installer is unsigned): only Restart does. On a Mac it says "Kepler X is available" with Download,
 * which opens the release page (an unsigned Mac app can't update itself). Each stage can be dismissed; dismissing the download
 * still lets the ready one come up, and Settings → Updates keeps the restart. The live region is
 * always in the page so screen readers hear it arrive.
 */
export function UpdateNotice() {
  const { snapshot, restart, download, dismiss } = useUpdates();
  const [error, setError] = useState<string | null>(null);
  const state = snapshot?.state;
  const visible = snapshot ? noticeVisible(snapshot) : false;

  // Kept by value: useLinger compares by identity, so a fresh object each render would loop.
  const stage: Shown["stage"] | null =
    state?.status === "restarting"
      ? "restarting"
      : visible && state?.status === "ready"
        ? "ready"
        : visible && state?.status === "downloading"
          ? "available"
          : visible && state?.status === "available"
            ? "found"
            : null;
  const version = state && "version" in state ? state.version : null;
  const percent = state?.status === "downloading" ? state.percent : 0;
  const current = useMemo<Shown | null>(
    () => (stage && version ? { version, stage, percent } : null),
    [stage, version, percent],
  );

  const shown = useLinger(current, LEAVE_MS);
  const leaving = current === null;
  const v = shown && <span className={styles.version}>{shown.version}</span>;

  return (
    <div role="status" aria-label="Update" className={styles.region}>
      <GlassPanel name="memento-update" open={!leaving}>
        {shown && (
          <div
            className={styles.notice}
            data-leaving={leaving ? "" : undefined}
            inert={leaving || shown.stage === "restarting"}
          >
            <span className={styles.icon}>
              <UpdateIcon />
            </span>
            <p className={styles.text}>
              {shown.stage === "restarting" && <>Restarting to install version {v}…</>}
              {shown.stage === "ready" && <>Version {v} is ready. Restart to update</>}
              {shown.stage === "found" && <>Version {v} is available</>}
              {shown.stage === "available" && (
                <>
                  Version {v} is available. Downloading…{" "}
                  <span className={styles.version}>{shown.percent}%</span>
                </>
              )}
            </p>
            {shown.stage === "ready" && (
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
            )}
            {shown.stage === "found" && (
              <button
                type="button"
                className={controls.primary}
                onClick={() => {
                  setError(null);
                  download().catch((e: unknown) =>
                    setError(e instanceof Error ? e.message : String(e)),
                  );
                }}
              >
                Download
              </button>
            )}
            {shown.stage !== "restarting" && (
              <button
                type="button"
                className={controls.icon}
                aria-label="Dismiss the update notice"
                title="Dismiss. Settings → Updates still has it."
                onClick={dismiss}
              >
                <ClearIcon />
              </button>
            )}
          </div>
        )}
      </GlassPanel>
      {error && (
        <p className={styles.error}>
          {`${shown?.stage === "found" ? "Couldn't open the release page." : "Couldn't restart."} ${error}`}
        </p>
      )}
    </div>
  );
}
