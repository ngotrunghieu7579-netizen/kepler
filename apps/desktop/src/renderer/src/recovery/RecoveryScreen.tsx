// What the window shows when the back end can't serve the app (G-1): the database can't be
// opened, a newer Kepler made it, the disk is full, or the back end keeps stopping. One sentence,
// the path, and the actions that apply.
import type { HostProblem } from "@kepler/backend/protocol";
import { type ReactNode, useState } from "react";
import controls from "../components/controls.module.css";
import { Logo } from "../components/Logo";
import { rpc } from "../host";
import { errorSentence, type HostResult } from "../rpc";
import { diagnosticsExtra } from "./host-state";
import styles from "./ProblemScreen.module.css";

type BackupInfo = HostResult<"listBackups">[number];

const when = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** The frame both problem screens share: the mark, a heading, what to know, the actions. */
export function ProblemFrame({
  title,
  labelledBy,
  children,
}: {
  title: string;
  labelledBy: string;
  children: ReactNode;
}) {
  return (
    <main className={styles.screen} aria-labelledby={labelledBy}>
      <div className={styles.column}>
        <p className={styles.brand}>
          <Logo size={20} />
          Kepler
        </p>
        <h1 id={labelledBy} className={styles.title}>
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

const sentence = (error: unknown) => errorSentence(error);

export function RecoveryScreen({ problem }: { problem: HostProblem }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);

  const act = async (run: () => Promise<string | undefined>) => {
    setBusy(true);
    setStatus("");
    try {
      const said = await run();
      if (said) setStatus(said);
    } catch (error) {
      setStatus(sentence(error));
    } finally {
      setBusy(false);
    }
  };

  const showBackups = () =>
    act(async () => {
      const list = await rpc.call("listBackups", {});
      setBackups(list);
      return list.length === 0 ? "There are no backups in the data folder." : undefined;
    });

  const restore = (backup: BackupInfo) =>
    act(async () => {
      await rpc.call("restoreBackup", { path: backup.path });
      // The file that couldn't be opened was kept beside it; start the back end on the restored one.
      await window.kepler.retryHost?.();
      return "Restored. Starting Kepler…";
    });

  const folder = problem.kind === "crashed" ? problem.path : parentFolder(problem.path);

  return (
    <ProblemFrame title={problem.message} labelledBy="recovery-title">
      <p className={styles.text}>
        {problem.kind === "newer"
          ? "Your memories are safe: this version of Kepler doesn't change them."
          : "Your memories have not been deleted."}
      </p>
      <p className={styles.path}>{problem.path}</p>

      <div className={styles.actions}>
        <button
          type="button"
          className={controls.primary}
          disabled={busy}
          onClick={() =>
            act(async () => {
              await window.kepler.retryHost?.();
              return "Trying again…";
            })
          }
        >
          Try again
        </button>
        <button
          type="button"
          className={controls.secondary}
          disabled={busy}
          onClick={() =>
            act(async () => {
              await window.kepler.openFolder(folder);
              return undefined;
            })
          }
        >
          Open the data folder
        </button>
        {problem.canRestore && backups === null && (
          <button
            type="button"
            className={controls.secondary}
            disabled={busy}
            onClick={showBackups}
          >
            Restore a backup
          </button>
        )}
        <button
          type="button"
          className={controls.secondary}
          disabled={busy}
          onClick={() =>
            act(async () => {
              await window.kepler.copyDiagnostics?.(await diagnosticsExtra(rpc, 1000));
              return "Diagnostics copied.";
            })
          }
        >
          Copy diagnostics
        </button>
      </div>
      <p className={styles.status} role="status">
        {status}
      </p>

      {problem.canRestore && backups && backups.length > 0 && (
        <section className={styles.backups} aria-labelledby="recovery-backups">
          <h2 id="recovery-backups" className={styles.subheading}>
            Restore a backup
          </h2>
          <p className={styles.text}>
            The file that can't be opened is kept beside the restored one, renamed. Newest first.
          </p>
          <ul className={styles.list}>
            {backups.map((backup) => (
              <li key={backup.path} className={styles.item}>
                <span className={styles.when}>{when.format(new Date(backup.time))}</span>
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={busy}
                  onClick={() => restore(backup)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </ProblemFrame>
  );
}

function parentFolder(path: string): string {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return cut > 0 ? path.slice(0, cut) : path;
}
