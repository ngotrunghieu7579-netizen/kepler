import { type ReactNode, useEffect, useId, useState } from "react";
import {
  allowsPrerelease,
  describeUpdate,
  releasePageUrl,
  type UpdateSnapshot,
} from "../../../../shared/updates";
import controls from "../../components/controls.module.css";
import {
  ClockIcon,
  FailedIcon,
  GraphicsIcon,
  HistoryIcon,
  ImportIcon,
  SummarizedIcon,
  UpdateIcon,
  VersionIcon,
  WaitingIcon,
} from "../../components/icons";
import { useUpdates } from "../../updates/useUpdates";
import { ExternalLink } from "./AboutSection";
import { ErrorText, formatWhen, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { UPDATES_COPY } from "./settings-copy";
import { useAppInfo } from "./useAppInfo";

const releases = "https://github.com/ngotrunghieu7579-netizen/memento/releases";

export function UpdatesSection() {
  const { snapshot, check, restart, download } = useUpdates();
  const info = useAppInfo();
  const [error, setError] = useState<unknown>(null);
  const status = snapshot?.state.status;
  const busy = status === "checking" || status === "downloading" || status === "restarting";
  const answered = snapshot !== null && status !== "idle";
  const version = snapshot?.current ?? info.data?.version;
  const state = snapshot?.state;
  const preview = version === "dev (browser)";
  const unavailable = status === "unavailable";

  let action: ReactNode = null;
  if (unavailable) {
    action = (
      <a className={controls.secondary} href={releases} target="_blank" rel="noreferrer">
        View releases
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="M3 13 13 3M4 3h9v9" />
        </svg>
      </a>
    );
  } else if (snapshot) {
    action =
      status === "available" ? (
        <button
          type="button"
          className={controls.primary}
          onClick={() => {
            setError(null);
            download().catch(setError);
          }}
        >
          Download
        </button>
      ) : status === "ready" ? (
        <button
          type="button"
          className={controls.primary}
          onClick={() => {
            setError(null);
            restart().catch(setError);
          }}
        >
          Restart to update
        </button>
      ) : (
        <button
          type="button"
          className={controls.secondary}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            setError(null);
            check().catch(setError);
          }}
        >
          Check for updates
        </button>
      );
  }

  return (
    <Section id="updates">
      <div className={styles.update} data-status={status ?? "idle"}>
        <div className={styles.updateTop}>
          <div className={styles.updateWords}>
            <h3 className={styles.updateVersion}>
              App updates
              {version && (
                <span className={styles.updateNumber}>{preview ? "Browser preview" : version}</span>
              )}
            </h3>
            <p className={styles.updateStatus} role={answered ? "status" : undefined}>
              <span className={styles.updateGlyph} aria-hidden="true">
                {preview ? <GraphicsIcon /> : <StatusGlyph status={status} />}
              </span>
              {unavailable
                ? "This build doesn't check for updates."
                : answered
                  ? describeUpdate(snapshot)
                  : UPDATES_COPY.idle}
            </p>
            {action}
          </div>
        </div>
        {state?.status === "downloading" && (
          <div
            className={styles.updateTrack}
            role="progressbar"
            aria-label={`Downloading version ${state.version}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.percent}
          >
            <span className={styles.updateFill} style={{ width: `${state.percent}%` }} />
          </div>
        )}
      </div>
      {snapshot && <UpdateFacts snapshot={snapshot} />}
      <ErrorText error={error} />
      <UsageCountRow />
    </Section>
  );
}

function StatusGlyph({ status }: { status: string | undefined }) {
  if (status === "up-to-date") return <SummarizedIcon />;
  if (status === "checking" || status === "downloading" || status === "restarting")
    return <WaitingIcon />;
  if (status === "error") return <FailedIcon />;
  return <UpdateIcon />;
}

function UpdateFacts({ snapshot }: { snapshot: UpdateSnapshot }) {
  const { state, current, mode } = snapshot;
  const unavailable = state.status === "unavailable";
  const last = state.status === "up-to-date" ? state.checkedAt : snapshot.lastUpToDate;
  const notes = "version" in state ? state.version : current;
  return (
    <div className={styles.updateDetails}>
      <h3>{unavailable ? "Desktop updates" : "Update details"}</h3>
      <dl className={styles.updateFacts}>
        {!unavailable && (
          <div>
            <dt>
              <VersionIcon />
              Release channel
            </dt>
            <dd>{allowsPrerelease(current) ? "Betas included" : "Stable only"}</dd>
          </div>
        )}
        <div>
          <dt>
            <ClockIcon />
            Automatic checks
          </dt>
          <dd>At startup, then every 4 hours</dd>
        </div>
        {unavailable ? (
          <>
            <div>
              <dt>
                <ImportIcon />
                Windows
              </dt>
              <dd>Downloads automatically. Restart to install.</dd>
            </div>
            <div>
              <dt>
                <GraphicsIcon />
                macOS
              </dt>
              <dd>Download and open the disk image.</dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt>
                <HistoryIcon />
                Last up to date
              </dt>
              <dd>{last ? formatWhen(last) : "Not yet"}</dd>
            </div>
            <div>
              <dt>
                <ImportIcon />
                Installation
              </dt>
              <dd>{mode === "notify" ? "From the disk image" : "When you restart"}</dd>
            </div>
            <div>
              <dt>
                <VersionIcon />
                Release notes
              </dt>
              <dd>
                <ExternalLink href={releasePageUrl(notes)}>{`What's new in ${notes}`}</ExternalLink>
              </dd>
            </div>
          </>
        )}
      </dl>
    </div>
  );
}

/** "Share an anonymous daily usage count": off until the person turns it on. */
function UsageCountRow() {
  const id = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const bridge = typeof window === "undefined" ? undefined : window.kepler;
  const get = bridge?.getUsagePing;
  const set = bridge?.setUsagePing;

  useEffect(() => {
    if (!get) return;
    let live = true;
    get()
      .then((value) => {
        if (live) setEnabled(value === true);
      })
      .catch(setError);
    return () => {
      live = false;
    };
  }, [get]);

  if (!get || !set) return null;

  const change = (value: boolean) => {
    setError(null);
    setSaving(true);
    set(value)
      .then(() => setEnabled(value))
      .catch(setError)
      .finally(() => setSaving(false));
  };

  return (
    <>
      {enabled !== null && (
        <Rows>
          <SettingRow
            title={UPDATES_COPY.usageTitle}
            titleFor={id}
            help={UPDATES_COPY.usageHelp}
            helpProps={{ id: `${id}-help` }}
          >
            <input
              id={id}
              type="checkbox"
              className={styles.check}
              aria-describedby={`${id}-help`}
              checked={enabled}
              aria-disabled={saving || undefined}
              onChange={(event) => {
                if (!saving) change(event.target.checked);
              }}
            />
          </SettingRow>
        </Rows>
      )}
      <ErrorText error={error} />
    </>
  );
}
