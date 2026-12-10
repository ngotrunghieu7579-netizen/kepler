import { SettingsSheet } from "../sheets/SettingsSheet";
import { useAppState } from "../state/app-state";
import styles from "./SettingsWindow.module.css";
import { useLinger } from "./useLinger";

/** How long the window takes to close (--dur: one step faster than it opens). */
const CLOSE_MS = 240;

/**
 * Settings, as its own floating window over the dimmed space: it is too large to unfold from
 * the dock. It rises from the dock as it opens and sinks back as it closes.
 */
export function SettingsWindow() {
  const [state] = useAppState();
  const open = state.sheet === "settings";
  const shown = useLinger(open ? "settings" : null, CLOSE_MS);
  if (!shown) return null;

  return (
    <div className={styles.place} data-open={open ? "" : undefined}>
      <section className={styles.window} inert={!open}>
        <SettingsSheet />
      </section>
    </div>
  );
}
