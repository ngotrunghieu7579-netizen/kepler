import { useState } from "react";
import controls from "../../components/controls.module.css";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";
import { openFolderOrSay, useAppInfo } from "./useAppInfo";

/** Where Kepler keeps everything: the database, transcript copies, documents, backups and logs. */
export function DataFolderSection() {
  const info = useAppInfo();
  const [error, setError] = useState<unknown>(null);
  const dir = info.data?.dataDir;

  return (
    <Section id="data-folder">
      <p className={styles.lead}>
        Everything Kepler knows lives in this folder on this PC: the database, transcript copies,
        project documents, backups and logs.
      </p>
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <p className={styles.rowLabel}>Location</p>
            <p className={`${styles.rowHelp} ${styles.path}`}>{dir ?? "…"}</p>
          </div>
          <button
            type="button"
            className={controls.secondary}
            disabled={!dir}
            onClick={() => {
              setError(null);
              if (dir) openFolderOrSay(dir, setError);
            }}
          >
            Open in Explorer
          </button>
        </div>
      </div>
      <ErrorText error={error} />
    </Section>
  );
}
