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
import {
  ErrorText,
  formatWhen,
  plural,
  ReadError,
  Result,
  Rows,
  Section,
  SettingRow,
} from "./Section";
import styles from "./settings.module.css";
import { BACKUP_COPY } from "./settings-copy";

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
  /** `settled(true)` runs once the host has kept it, `settled(false)` when it failed. */
  onSave(keep: number, settled: (ok: boolean) => void): void;
}) {
  const id = useId();
  const [text, setText] = useState(String(keep));
  // The value last sent: Enter then leaving the field is one save, not two (G-25).
  const sent = useRef(keep);
  const inFlight = useRef<number | null>(null);
  useEffect(() => {
    sent.current = keep;
    inFlight.current = null;
    setText(String(keep));
  }, [keep]);
  const save = () => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > 1000) setText(String(keep));
    else if (n !== sent.current && n !== inFlight.current) {
      // Remembered as sent only once saved: after a failure the same number can be sent again.
      inFlight.current = n;
      onSave(n, (ok) => {
        inFlight.current = null;
        if (ok) sent.current = n;
      });
    }
  };
  return (
    <SettingRow title="Backups to keep" titleFor={id} help={BACKUP_COPY.keepHint}>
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
    </SettingRow>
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
 * Backups of the database, restoring one, and exporting everything. A backup holds the memories,
 * projects, sessions and summaries only; the copy says so, so nobody counts on it for their
 * documents or transcripts. No file names or paths are shown: the list is by date.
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

  const save = (change: { daily?: boolean; keep?: number }, settled?: (ok: boolean) => void) =>
    setSettings.mutate(change, {
      onSuccess: () => {
        settled?.(true);
        refresh("backupSettings", "backups");
      },
      onError: () => settled?.(false),
    });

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
      <p className={styles.intro}>
        Backups include memories, projects and session records. {BACKUP_COPY.excludes}
      </p>

      <ReadError what="the backup settings" queries={[settings, backups]} />
      <Rows>
        {settings.data && (
          <>
            <SettingRow title="Back up every day" titleFor={dailyId} help={BACKUP_COPY.dailyHint}>
              <input
                id={dailyId}
                type="checkbox"
                className={styles.check}
                checked={settings.data.daily}
                aria-disabled={setSettings.isPending || undefined}
                onChange={(event) => {
                  if (!setSettings.isPending) save({ daily: event.target.checked });
                }}
              />
            </SettingRow>
            <KeepField
              keep={settings.data.keep}
              saving={setSettings.isPending}
              onSave={(keep, settled) => save({ keep }, settled)}
            />
          </>
        )}
        <SettingRow
          title="Latest backup"
          help={
            list[0]
              ? formatWhen(list[0].time)
              : backups.isSuccess
                ? "None yet."
                : backups.isPending
                  ? "Checking…"
                  : "Unknown."
          }
        >
          <button
            type="button"
            className={controls.secondary}
            aria-disabled={backupNow.isPending || undefined}
            onClick={() => {
              if (!backupNow.isPending) backupNow.mutate({});
            }}
          >
            {backupNow.isPending ? "Backing up…" : "Back up now"}
          </button>
        </SettingRow>
      </Rows>
      <ErrorText error={setSettings.error} />
      <Result>{backupNow.data ? BACKUP_COPY.backedUp : ""}</Result>
      <ErrorText error={backupNow.error} stillRunning={BACKUP_COPY.backupStillRunning} />

      <h3 className={styles.subheading}>Backups</h3>
      {backups.isSuccess && list.length === 0 && <p className={styles.empty}>{BACKUP_COPY.none}</p>}
      {list.length > 0 && (
        <ul className={styles.list}>
          {list.map((b) => (
            <li key={b.path}>
              <span className={styles.what}>
                {formatWhen(b.time)} <span className={styles.size}>{megabytes(b.size)}</span>
              </span>
              <button
                type="button"
                className={controls.secondary}
                aria-label={`Restore the backup from ${formatWhen(b.time)}`}
                aria-disabled={restore.running || undefined}
                onClick={() => {
                  if (!restore.running) setRestoring(b);
                }}
              >
                Restore…
              </button>
            </li>
          ))}
        </ul>
      )}
      <Result>
        {restore.running
          ? BACKUP_COPY.restoring
          : restore.last?.status === "success" && restore.last.data
            ? BACKUP_COPY.restored
            : restore.finishedLate
              ? BACKUP_COPY.restoredLate
              : ""}
      </Result>
      {!restore.running && (
        <ErrorText
          error={restore.last?.status === "error" ? restore.last.error : null}
          stillRunning={BACKUP_COPY.restoreStillRunning}
        />
      )}

      {restoring && (
        <ConfirmDialog
          title={`Restore the backup from ${formatWhen(restoring.time)}?`}
          destructive
          confirmLabel="Restore"
          onCancel={() => setRestoring(null)}
          onConfirm={() => {
            setRestoring(null);
            restore.start({ path: restoring.path });
          }}
        >
          <p>{BACKUP_COPY.restoreAsk}</p>
        </ConfirmDialog>
      )}

      <h3 className={styles.subheading}>Export</h3>
      <Rows>
        <SettingRow title={BACKUP_COPY.exportTitle} help={BACKUP_COPY.exportHint}>
          <button
            type="button"
            className={controls.secondary}
            aria-disabled={exportAll.isPending || undefined}
            onClick={() => {
              if (!exportAll.isPending) void exportEverything();
            }}
          >
            {exportAll.isPending ? "Exporting…" : "Export everything…"}
          </button>
        </SettingRow>
      </Rows>
      <Result>
        {exportAll.data && exportedTo
          ? `Exported ${plural(exportAll.data.files, "file", "files")} to ${exportedTo}.`
          : ""}
      </Result>
      <ErrorText
        error={pickError ?? exportAll.error}
        stillRunning={BACKUP_COPY.exportStillRunning}
      />
    </Section>
  );
}
