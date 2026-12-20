import { useState } from "react";
import controls from "../../components/controls.module.css";
import { DataFolderIcon, ProjectsIcon, SessionsIcon, ViewsIcon } from "../../components/icons";
import { useDockCounts } from "../../data/queries";
import { ErrorText, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { DATA_FOLDER_COPY } from "./settings-copy";
import { openFolderOrSay, useAppInfo } from "./useAppInfo";

/**
 * Where Kepler keeps everything. The page says so in a sentence and offers to open the folder: the
 * location itself is Kepler's own, not something to read, so it is never printed.
 */
export function DataFolderSection() {
  const info = useAppInfo();
  const counts = useDockCounts();
  const [error, setError] = useState<unknown>(null);
  const dir = info.data?.dataDir;

  return (
    <Section
      id="data-folder"
      description="Memento stores memories, projects and session history on this computer."
    >
      <Rows>
        <SettingRow
          icon={<DataFolderIcon />}
          title={DATA_FOLDER_COPY.title}
          help="Open the folder in your file manager."
        >
          <button
            type="button"
            className={controls.secondary}
            disabled={!dir}
            onClick={() => {
              setError(null);
              if (dir) openFolderOrSay(dir, setError);
            }}
          >
            {DATA_FOLDER_COPY.open}
          </button>
        </SettingRow>
      </Rows>
      <ErrorText error={error} />
      <h3 className={styles.subheading}>Active records</h3>
      <Rows>
        <SettingRow title="Projects" icon={<ProjectsIcon />}>
          <span className={styles.rowNumber}>{counts.projects?.toLocaleString() ?? "–"}</span>
        </SettingRow>
        <SettingRow title="Memories" icon={<ViewsIcon />}>
          <span className={styles.rowNumber}>{counts.memories?.toLocaleString() ?? "–"}</span>
        </SettingRow>
        <SettingRow title="Sessions" icon={<SessionsIcon />}>
          <span className={styles.rowNumber}>{counts.sessions?.toLocaleString() ?? "–"}</span>
        </SettingRow>
      </Rows>
    </Section>
  );
}
