import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import dialogStyles from "../../components/ConfirmDialog.module.css";
import controls from "../../components/controls.module.css";
import { ChosenIcon, ClockIcon, FailedIcon } from "../../components/icons";
import { rpc } from "../../host";
import { errorSentence, type HostParams, type HostResult } from "../../rpc";
import styles from "../SkillsSheet.module.css";

type Status = HostResult<"skillSharing">;
export type SharedSkill = Status["skills"][number];
const key = ["skillSharing"] as const;

export function useSkillSharing() {
  const query = useQuery({
    queryKey: key,
    queryFn: () => rpc.call("skillSharing", { action: "status" }),
    refetchInterval: (q) => (q.state.data?.mode === "off" ? false : 1000),
    retry: false,
  });
  const status = query.data;
  const byName = useMemo(() => {
    const map = new Map<string, SharedSkill>();
    if (!query.error && !status?.error) {
      for (const item of status?.skills ?? []) {
        for (const name of item.names) map.set(name, item);
      }
    }
    return map;
  }, [status, query.error]);
  return { status, byName, error: query.error };
}

const labels = {
  synced: "Synced",
  pending: "Sync pending",
  conflict: "Conflicting edits",
  skipped: "Sync skipped",
};

export function SyncMark({ item, detail = false }: { item: SharedSkill; detail?: boolean }) {
  const title =
    item.reason ??
    (item.state === "synced" ? "Synced across all three personal folders" : "Sync pending");
  return (
    <span
      className={styles.syncMark}
      title={title}
      role="img"
      aria-label={title}
      data-state={item.state}
    >
      {item.state === "synced" ? (
        <ChosenIcon size={15} />
      ) : item.state === "pending" ? (
        <ClockIcon />
      ) : (
        <FailedIcon />
      )}
      {detail && labels[item.state]}
    </span>
  );
}

export function SkillSharing({ status, loadError }: { status?: Status; loadError: Error | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(action: HostParams<"skillSharing">["action"]) {
    setBusy(true);
    setError("");
    try {
      const result = await rpc.call("skillSharing", { action });
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, result);
    } catch (e) {
      setError(errorSentence(e));
    } finally {
      setBusy(false);
    }
  }
  const enabled = status && status.mode !== "off";
  const issue = error || status?.error || (loadError && errorSentence(loadError));
  const pending = status?.skills.filter((s) => s.state === "pending").length ?? 0;
  const synced = status?.skills.filter((s) => s.state === "synced").length ?? 0;
  const warning = issue
    ? "Sync unavailable"
    : status?.skipped.length
      ? `${status.skipped.length} skipped`
      : "";

  return (
    <>
      <button
        type="button"
        className={controls.secondary}
        onClick={() => dialog.current?.showModal()}
        title={warning || (enabled ? `${synced} synced, ${pending} pending` : undefined)}
      >
        Skill sync{status ? ` · ${status.mode}` : ""}
        {warning && (
          <span role="img" className={styles.syncMark} aria-label={warning}>
            <FailedIcon />
          </span>
        )}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="sharing-title"
        className={styles.sharing}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className={dialogStyles.dialog}>
          <h2 id="sharing-title" className={dialogStyles.title}>
            Skill sync
          </h2>
          <div className={dialogStyles.body}>
            Copy personal skill folders, including scripts, between Codex, Claude Code and the
            shared .agents folder on this computer. Project and plugin skills stay separate.
          </div>
          <div className={styles.shareRow}>
            <strong>Sync skills</strong>
            <button
              type="button"
              className={controls.secondary}
              disabled={busy || !status}
              onClick={() => void change(enabled ? "off" : "manual")}
            >
              {enabled ? "Turn off" : "Turn on"}
            </button>
          </div>
          {enabled && (
            <>
              <label className={styles.shareRow}>
                Sync automatically
                <input
                  type="checkbox"
                  checked={status.mode === "automatic"}
                  disabled={busy}
                  onChange={(e) => void change(e.target.checked ? "automatic" : "manual")}
                />
              </label>
              <div className={dialogStyles.body}>
                {status.mode === "automatic"
                  ? "Syncs changes while Memento is open and rechecks every 30 seconds."
                  : "Only syncs when you choose Sync now."}{" "}
                Missing folders are restored. Conflicts and file removals are skipped.
              </div>
              <div role="status" className={dialogStyles.body}>
                {status.running && status.mode === "automatic"
                  ? "Syncing…"
                  : status.lastRun
                    ? `Last sync at ${new Date(status.lastRun).toLocaleTimeString()} — ${status.copied} ${status.copied === 1 ? "folder" : "folders"} updated.`
                    : "No sync yet."}
                <p>
                  {synced} synced, {pending} pending, {status.skipped.length} skipped
                </p>
                {status.skipped.length > 0 && (
                  <ul className={styles.syncIssues}>
                    {status.skills
                      .filter((s) => s.reason)
                      .map((s) => (
                        <li key={s.folder}>
                          <strong>{s.folder}</strong> — {s.reason}
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </>
          )}
          {issue && (
            <p role="alert" className={controls.error}>
              {issue}
            </p>
          )}
          <div className={dialogStyles.actions}>
            <button
              type="button"
              className={controls.secondary}
              onClick={() => dialog.current?.close()}
            >
              Done
            </button>
            {enabled && (
              <button
                type="button"
                className={controls.primary}
                disabled={busy || status.running}
                onClick={() => void change("sync")}
              >
                Sync now
              </button>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}
