import type { BackupInfo } from "@kepler/backend/protocol";
import {
  type MutationState,
  useIsMutating,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { useHostMutation, useLongCall } from "../../data/mutations";
import { keys, useBackupSettings, useBackups, useRefreshSettings } from "../../data/queries";
import { rpc } from "../../host";
import { isStillRunning } from "../../rpc";
import { ErrorText, fileName, formatWhen, plural, ReadError, Result, Section } from "./Section";
import styles from "./settings.module.css";

const megabytes = (bytes: number) =>
  `${(bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;

/** How many to keep: typed, then saved when the field is left or Enter is pressed. */
function KeepField({
  keep,
  saving,
  onSave,
}: {
  keep: number;
  saving: boolean;
  onSave(keep: number): void;
}) {
  const id = useId();
  const [text, setText] = useState(String(keep));
  // The value last sent: Enter then leaving the field is one save, not two (G-25).
  const sent = useRef(keep);
  useEffect(() => {
    sent.current = keep;
    setText(String(keep));
  }, [keep]);
  const save = () => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > 1000) setText(String(keep));
    else if (n !== sent.current) {
      sent.current = n;
      onSave(n);
    }
  };
  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <label className={styles.rowLabel} htmlFor={id}>
          Backups to keep
        </label>
        <p className={styles.rowHelp}>The oldest goes when a new one would pass this number.</p>
      </div>
      <input
        id={id}
        type="number"
        min={1}
        max={1000}
        inputMode="numeric"
        className={`${controls.field} ${styles.number}`}
        value={text}
        readOnly={saving}
        aria-busy={saving}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") save();
        }}
      />
    </div>
  );
}

const RESTORE = ["restoreBackup"] as const;
type RestoreState = MutationState<{ safetyBackup: string }, Error, { path: string }>;

/**
 * Restoring a backup can take minutes on a big store. The restore lives in the query client, not
 * in this section: closing Settings meanwhile loses nothing, every Restore button stays off while
 * one runs (also after Settings is opened again), and the last one's answer is still shown.
 */
function useRestore() {
  const client = useQueryClient();
  const restore = useMutation({
    mutationKey: RESTORE,
    mutationFn: (params: { path: string }) => rpc.call("restoreBackup", params),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.backups() }),
  });
  const pending = useIsMutating({ mutationKey: RESTORE }) > 0;
  const last = useMutationState<RestoreState>({
    filters: { mutationKey: RESTORE },
    select: (m) => m.state as RestoreState,
  }).at(-1);
  // A restore past the 10-minute call limit may still run in the host: ask the host, not the
  // call, so the buttons stay off until it is really done (G-26).
  const overran = !pending && last?.status === "error" && isStillRunning(last.error);
  const host = useQuery({
    queryKey: ["restoreRunning", last?.submittedAt],
    queryFn: () => rpc.call("restoreRunning", {}),
    enabled: overran,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data === false ? false : 2_000),
  });
  const running = pending || (overran && host.data !== false);
  useEffect(() => {
    if (overran && host.data === false) void client.invalidateQueries({ queryKey: keys.backups() });
  }, [overran, host.data, client]);
  const finishedLate = overran && host.data === false;
  return { start: restore.mutate, running, finishedLate, last: finishedLate ? undefined : last };
}

/**
 * Backups of the database, restoring one, and exporting everything. A backup is kepler.db only;
 * the copy says so, so nobody counts on it for their documents or transcripts.
 */
export function BackupSection() {
  const backups = useBackups();
  const settings = useBackupSettings();
  const refresh = useRefreshSettings();
  const setSettings = useHostMutation("setBackupSettings");
  // Long calls live in the query client: leaving this page and coming back keeps them (G-18).
  const backupNow = useLongCall("backupNow", () => refresh("backups"));
  const restore = useRestore();
  const exportAll = useLongCall("exportEverything");
  const [restoring, setRestoring] = useState<BackupInfo | null>(null);
  const [pickError, setPickError] = useState<unknown>(null);
  const exportedTo = exportAll.variables?.dir ?? null;
  const dailyId = useId();
  const list = backups.data ?? [];

  const save = (change: { daily?: boolean; keep?: number }) =>
    setSettings.mutate(change, { onSuccess: () => refresh("backupSettings", "backups") });

  const exportEverything = async () => {
    setPickError(null);
    let dir: string | null;
    try {
      dir = await window.kepler.pickFolder("export");
    } catch (error) {
      setPickError(error);
      return;
    }
    if (!dir) return;
    exportAll.mutate({ dir });
  };

  return (
    <Section id="backup">
      <p className={styles.lead}>
        A backup is a copy of Kepler's database, kepler.db: your memories, projects, sessions and
        summaries. It does not hold project documents or transcripts; back up the data folder for
        those.
      </p>

      <ReadError what="the backup settings" queries={[settings, backups]} />
      <div className={styles.rows}>
        {settings.data && (
          <>
            <div className={styles.row}>
              <div className={styles.rowText}>
                <label className={styles.rowLabel} htmlFor={dailyId}>
                  Back up every day
                </label>
                <p className={styles.rowHelp}>A copy of kepler.db, once a day.</p>
              </div>
              <input
                id={dailyId}
                type="checkbox"
                className={styles.check}
                checked={settings.data.daily}
                disabled={setSettings.isPending}
                onChange={(event) => save({ daily: event.target.checked })}
              />
            </div>
            <KeepField
              keep={settings.data.keep}
              saving={setSettings.isPending}
              onSave={(keep) => save({ keep })}
            />
          </>
        )}
        <div className={styles.row}>
          <div className={styles.rowText}>
            <p className={styles.rowLabel}>Latest backup</p>
            <p className={styles.rowHelp}>
              {list[0]
                ? formatWhen(list[0].time)
                : backups.isSuccess
                  ? "None yet."
                  : backups.isPending
                    ? "Checking…"
                    : "Unknown."}
            </p>
          </div>
          <button
            type="button"
            className={controls.secondary}
            disabled={backupNow.isPending}
            onClick={() => backupNow.mutate({})}
          >
            {backupNow.isPending ? "Backing up…" : "Back up now"}
          </button>
        </div>
      </div>
      <ErrorText error={setSettings.error} />
      <Result>{backupNow.data ? `Backed up to ${fileName(backupNow.data.path)}.` : ""}</Result>
      <ErrorText
        error={backupNow.error}
        stillRunning="This backup may still be running. When it's done, it shows in the list below."
      />

      <h3 className={styles.subheading}>Backups</h3>
      {backups.isSuccess && list.length === 0 && <p className={styles.empty}>No backups yet.</p>}
      {list.length > 0 && (
        <ul className={styles.list}>
          {list.map((b) => (
            <li key={b.path}>
              <span className={styles.what}>
                {formatWhen(b.time)} <span className={styles.size}>{megabytes(b.size)}</span>
              </span>
              <button
                type="button"
                className={controls.button}
                aria-label={`Restore the backup from ${formatWhen(b.time)}`}
                disabled={restore.running}
                onClick={() => setRestoring(b)}
              >
                Restore…
              </button>
            </li>
          ))}
        </ul>
      )}
      <Result>
        {restore.running
          ? "Restoring. Everything else waits until it's done."
          : restore.last?.status === "success" && restore.last.data
            ? `Restored. What you had before is kept as ${fileName(restore.last.data.safetyBackup)}.`
            : restore.finishedLate
              ? "The restore is done. What you had before is kept as the newest backup."
              : ""}
      </Result>
      {!restore.running && (
        <ErrorText
          error={restore.last?.status === "error" ? restore.last.error : null}
          stillRunning="The restore is taking long and may still be running. Check the backups list in a few minutes: when it's done, the backup of what you had before is at the top."
        />
      )}

      {restoring && (
        <ConfirmDialog
          title={`Restore the backup from ${formatWhen(restoring.time)}?`}
          confirmLabel="Restore"
          onCancel={() => setRestoring(null)}
          onConfirm={() => {
            setRestoring(null);
            restore.start({ path: restoring.path });
          }}
        >
          <p>
            Your memories, projects and sessions go back to how they were then. Kepler backs up what
            you have now first, so you can come back to it.
          </p>
        </ConfirmDialog>
      )}

      <h3 className={styles.subheading}>Export</h3>
      <p className={styles.text}>
        One Markdown file per memory, plus kepler-export.json with everything, into a folder you
        choose.
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.secondary}
          disabled={exportAll.isPending}
          onClick={exportEverything}
        >
          {exportAll.isPending ? "Exporting…" : "Export everything…"}
        </button>
      </div>
      <Result>
        {exportAll.data && exportedTo
          ? `Exported ${plural(exportAll.data.files, "file", "files")} to ${exportedTo}.`
          : ""}
      </Result>
      <ErrorText
        error={pickError ?? exportAll.error}
        stillRunning={`The export may still be running. Check ${exportedTo ?? "the folder"}: kepler-export.json is written last.`}
      />
    </Section>
  );
}
