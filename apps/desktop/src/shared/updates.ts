// In-app updates, the part with no Electron in it: which releases a build takes, whether it checks at
// all, the state Settings and the notice show, and their words. Main (main/updates.ts) drives it with
// electron-updater's events; the renderer only reads it.

/**
 * How updates arrive. Windows (`install`): downloaded in the background, installed by Restart.
 * macOS (`notify`): Squirrel.Mac only installs a signed app, so Kepler only says a new version is
 * out and Download opens its release page; the person installs it from the disk image.
 */
export type UpdateMode = "install" | "notify";

export function updateModeFor(platform: string): UpdateMode {
  return platform === "darwin" ? "notify" : "install";
}

/** The release page Download opens in `notify` mode (the repo electron-builder.yml publishes to). */
export function releasePageUrl(version: string): string {
  return `https://github.com/ngotrunghieu7579-netizen/memento/releases/tag/v${version}`;
}

/** What the updater is doing, as Settings → About and the notice show it. */
export type UpdateState =
  /** A development build (or KEPLER_UPDATES=off): it never checks. */
  | { status: "unavailable" }
  /** Nothing has been checked yet in this run. */
  | { status: "idle" }
  | { status: "checking"; manual: boolean }
  | { status: "up-to-date"; checkedAt: string }
  | { status: "downloading"; version: string; percent: number; manual: boolean }
  /** `notify` mode: a newer version is out; Download opens its release page. Nothing is downloaded. */
  | { status: "available"; version: string }
  | { status: "ready"; version: string }
  /** The user clicked Restart: the back end is stopping and the installer is about to run. */
  | { status: "restarting"; version: string }
  | { status: "error"; message: string };

export interface UpdateSnapshot {
  /** This build's version. */
  current: string;
  mode: UpdateMode;
  state: UpdateState;
  /**
   * The notice the user dismissed, as `available:<version>` or `ready:<version>`: dismissing the
   * download doesn't hide the later "ready" notice. Settings still offers the restart.
   */
  dismissed: string | null;
  /** When a check last said there was nothing newer. Kept so a quiet background failure can fall back to it. */
  lastUpToDate: string | null;
}

export type UpdateEvent =
  | { type: "check"; manual: boolean }
  | { type: "available"; version: string }
  | { type: "not-available"; at: string }
  | { type: "progress"; percent: number }
  | { type: "downloaded"; version: string }
  | { type: "restart" }
  | { type: "error"; message: string }
  | { type: "dismiss" };

/** First check this long after start, so it doesn't compete with opening the window and the back end. */
export const FIRST_CHECK_DELAY_MS = 30_000;
/** Then this often. */
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * A pre-release build (a "-" suffix, as in 0.1.0-beta.1) takes pre-releases; a stable build takes
 * stable releases only. Build metadata after "+" doesn't count.
 */
export function allowsPrerelease(version: string): boolean {
  return (version.split("+")[0] ?? "").includes("-");
}

/**
 * Memento's early betas were tagged with a hyphen (0.1.0-beta-4, 0.1.0-beta-4.1). electron-updater
 * reads "beta-4" as a custom release channel, so each of these builds would be pinned to a channel
 * of its own that no other tag shares, and would skip standard betas and stable releases.
 */
export function isHyphenatedBeta(version: string): boolean {
  return /^\d+\.\d+\.\d+-beta-\d+(?:\.\d+)*$/.test(version.split("+")[0] ?? "");
}

/** Only the installed app checks: never a development build, a test run, or KEPLER_UPDATES=off. */
export function shouldCheck(packaged: boolean, env: Record<string, string | undefined>): boolean {
  return packaged && env.KEPLER_UPDATES !== "off";
}

export function initialSnapshot(
  current: string,
  checks: boolean,
  mode: UpdateMode = "install",
): UpdateSnapshot {
  return {
    current,
    mode,
    state: checks ? { status: "idle" } : { status: "unavailable" },
    dismissed: null,
    lastUpToDate: null,
  };
}

/** Where a background check that failed goes back to: it says nothing, unless the user asked. */
function quiet(s: UpdateSnapshot): UpdateState {
  return s.lastUpToDate ? { status: "up-to-date", checkedAt: s.lastUpToDate } : { status: "idle" };
}

/** The state machine. Pure: main applies electron-updater's events and the user's clicks through it. */
export function reduceUpdate(s: UpdateSnapshot, event: UpdateEvent): UpdateSnapshot {
  const { state } = s;
  if (state.status === "unavailable") return s;
  const to = (next: UpdateState): UpdateSnapshot => ({ ...s, state: next });

  switch (event.type) {
    case "check":
      // A download under way or a version waiting for the restart: nothing new to look for.
      if (["downloading", "ready", "restarting"].includes(state.status)) return s;
      // A background check never turns an answer the user asked for into a spinner.
      if (state.status === "checking") return event.manual ? to({ ...state, manual: true }) : s;
      return to({ status: "checking", manual: event.manual });
    case "available":
      if (state.status === "ready" || state.status === "restarting") return s;
      if (s.mode === "notify") return to({ status: "available", version: event.version });
      return to({
        status: "downloading",
        version: event.version,
        percent: 0,
        manual: state.status === "checking" && state.manual,
      });
    case "progress": {
      if (state.status !== "downloading") return s;
      const percent = Math.max(0, Math.min(100, Math.floor(event.percent)));
      return percent === state.percent ? s : to({ ...state, percent });
    }
    case "downloaded":
      if (state.status === "restarting") return s;
      return to({ status: "ready", version: event.version });
    case "not-available":
      if (state.status !== "checking") return s;
      return { ...s, state: { status: "up-to-date", checkedAt: event.at }, lastUpToDate: event.at };
    case "restart":
      return state.status === "ready" ? to({ status: "restarting", version: state.version }) : s;
    case "error":
      // The restart failed: say so. The download stays, so the next start offers it again.
      if (state.status === "restarting") return to({ status: "error", message: event.message });
      if ((state.status === "checking" || state.status === "downloading") && state.manual)
        return to({ status: "error", message: event.message });
      if (state.status === "checking" || state.status === "downloading") return to(quiet(s));
      // A version is ready, or nothing was going on: an error from elsewhere changes nothing shown.
      return s;
    case "dismiss": {
      const key = noticeKey(state);
      return key ? { ...s, dismissed: key } : s;
    }
  }
}

/** Which notice a state shows, or null: one while a new version downloads, another once it is ready. */
function noticeKey(state: UpdateState): string | null {
  if (state.status === "downloading" || state.status === "available")
    return `available:${state.version}`;
  if (state.status === "ready") return `ready:${state.version}`;
  return null;
}

/**
 * True while the notice should pop up: a new version was found (downloading) or is ready, and
 * that notice wasn't dismissed. The restart notice shows even if the download one was dismissed.
 */
export function noticeVisible(s: UpdateSnapshot): boolean {
  const key = noticeKey(s.state);
  return key !== null && s.dismissed !== key;
}

export function noticeText(version: string): string {
  return `Version ${version} is ready. Restart to update`;
}

/**
 * electron-updater's errors carry stacks, URLs and HTTP dumps. Settings shows one short sentence;
 * the whole text goes to logs\updates.log.
 */
export function friendlyError(raw: string): string {
  if (
    /ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ETIMEDOUT|ERR_CONNECTION/.test(
      raw,
    )
  )
    return "GitHub couldn't be reached. Check the connection and try again.";
  if (
    /ERR_UPDATER_NO_PUBLISHED_VERSIONS|ERR_UPDATER_LATEST_VERSION_NOT_FOUND|No published versions on GitHub/.test(
      raw,
    )
  )
    return "No compatible release was found on GitHub.";
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND/.test(raw))
    return "The newest release on GitHub has no update file (latest.yml).";
  if (/sha512 checksum mismatch|ERR_CHECKSUM_MISMATCH/i.test(raw))
    return "The download didn't match its checksum, so it was thrown away.";
  if (/\b403\b|rate limit/i.test(raw)) return "GitHub refused the check for now. Try again later.";
  const first = (raw.split("\n")[0] ?? "").replace(/^Error:\s*/, "").trim();
  if (!first) return "Something went wrong.";
  return first.length > 160 ? `${first.slice(0, 157)}…` : first;
}

/** One line for Settings → About, in words: state is never colour alone. */
export function describeUpdate(s: UpdateSnapshot): string {
  const { state } = s;
  switch (state.status) {
    case "unavailable":
      return "This build doesn't check for updates. The installed app does.";
    case "idle":
      return "The app checks GitHub for a new version at start and every 4 hours.";
    case "checking":
      return "Checking for updates…";
    case "up-to-date":
      return "The app is up to date.";
    case "downloading":
      return `Downloading version ${state.version}: ${state.percent}%`;
    case "available":
      return `Version ${state.version} is available. Download it, then open the disk image and drag the app into Applications.`;
    case "ready":
      return noticeText(state.version);
    case "restarting":
      return `Restarting to install version ${state.version}…`;
    case "error":
      return `Couldn't update. ${state.message}`;
  }
}
