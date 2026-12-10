import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { useIgnoredPaths, useRefreshSettings } from "../../data/queries";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

/** Folders marked "not a project". Un-ignore lets Claude Code ask about the folder again. */
export function IgnoredFoldersSection() {
  const ignored = useIgnoredPaths();
  const refresh = useRefreshSettings();
  const unignore = useHostMutation("unignorePath");
  const paths = ignored.data ?? [];

  return (
    <Section id="ignored-folders">
      <p className={styles.lead}>
        Claude Code sessions in these folders aren't filed under a project, and Claude doesn't ask
        about them.
      </p>
      {ignored.isSuccess && paths.length === 0 && (
        <p className={styles.empty}>
          No ignored folders. When you tell Claude a folder isn't a project, it shows up here.
        </p>
      )}
      {paths.length > 0 && (
        <ul className={styles.list}>
          {paths.map((p) => (
            <li key={p.path}>
              <span className={styles.path}>{p.path}</span>
              <button
                type="button"
                className={controls.button}
                disabled={unignore.isPending}
                onClick={() =>
                  unignore.mutate({ path: p.path }, { onSuccess: () => refresh("ignoredPaths") })
                }
              >
                Un-ignore
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={unignore.error ?? ignored.error} />
    </Section>
  );
}
