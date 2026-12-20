import { useEffect, useRef, useState } from "react";
import dialogStyles from "../../components/ConfirmDialog.module.css";
import controls from "../../components/controls.module.css";
import { rpc } from "../../host";
import { errorSentence, type HostParams, type HostResult } from "../../rpc";
import styles from "../SkillsSheet.module.css";

export function SkillSharing() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<HostResult<"skillSharing">>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let current = true;
    const refresh = () =>
      rpc
        .call("skillSharing", { action: "status" })
        .then((s) => {
          if (current) setStatus(s);
        })
        .catch((e) => {
          if (current) setError(errorSentence(e));
        });
    if (busy) return;
    void refresh();
    const timer = open ? setInterval(refresh, 2000) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [open, busy]);
  async function change(action: HostParams<"skillSharing">["action"]) {
    setBusy(true);
    setError("");
    try {
      const result = await rpc.call("skillSharing", { action });
      setStatus(result);
      if (result.copied && (action === "sync" || action === "automatic"))
        await rpc.call("resyncSkills", {});
    } catch (e) {
      setError(errorSentence(e));
    } finally {
      setBusy(false);
    }
  }
  const enabled = status && status.mode !== "off";
  return (
    <>
      <button
        type="button"
        className={controls.secondary}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        Skill sync{status ? ` · ${status.mode}` : ""}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="sharing-title"
        className={styles.sharing}
        onClose={() => setOpen(false)}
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
                  ? "Checks every 30 seconds while Kepler is open."
                  : "Only syncs when you choose Sync now."}{" "}
                Missing skills are copied back. Conflicting edits are skipped.
              </div>
              <div role="status" className={dialogStyles.body}>
                {status.running
                  ? "Syncing…"
                  : status.lastRun
                    ? "Last sync at " +
                      new Date(status.lastRun).toLocaleTimeString() +
                      " — " +
                      status.copied +
                      " folders updated."
                    : "No sync yet."}
                {status.skipped.length > 0 && (
                  <p>Skipped conflicting or unsupported folders — {status.skipped.join(", ")}</p>
                )}
              </div>
            </>
          )}
          {(error || status?.error) && (
            <p role="alert" className={controls.error}>
              {error || status?.error}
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
