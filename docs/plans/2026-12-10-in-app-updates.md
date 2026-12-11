# In-app updates: plan and design note

Date: 2026-12-10. Replaces "no auto-update in v1". The user chose full in-app updates through `electron-updater`, reading this repo's GitHub Releases, with a click-to-restart notice and no silent install while the app is unsigned.

## What the user sees

- The installed app checks GitHub Releases about 30 s after it starts, then every 4 hours. A development build never checks: main constructs `electron-updater`'s `NsisUpdater` only when `app.isPackaged` (and not with `KEPLER_UPDATES=off`), and only the installed app has an `app-update.yml`.
- A newer version downloads in the background. A pop-up comes up at the bottom left as soon as it is found (**"Kepler X is available. Downloading… N%"**), then says **"Kepler X is ready. Restart to update"**, with Restart. Each can be dismissed; dismissing the download one still lets the ready one come up, and Settings → Updates still offers the restart. *(Changed 2026-12-11: the pop-up first showed only once the download was ready.)*
- Settings → **Updates** (its own page since 2026-12-11, at the user's request) is just **Check for updates** (or **Restart to update** once ready) and one line answering it in words, never colour alone. About keeps the version.
- Nothing installs unless the user clicks Restart (`autoInstallOnAppQuit = false`). After the click, the installer runs with `/S --updated --force-run`: no wizard, then Kepler opens again. The click is the consent; Windows shows no SmartScreen prompt for an update the app started itself.
- Errors from background checks stay quiet (logged only). An error shows only after a manual check.

## Channels

- The build is a pre-release when its version has a `-` suffix (`0.1.0-beta.1`). It sets `allowPrerelease = true` and takes the newest stable or `alpha`/`beta` release. A stable build sets `allowPrerelease = false` and asks GitHub for `/releases/latest`, which never returns a pre-release.
- `electron-updater`'s GitHub provider skips pre-releases with other suffixes, such as `-rc.1`, when it looks from a `beta` build. **Use `-alpha.N` or `-beta.N` for pre-release tags.**
- With the GitHub provider, electron-builder always writes `latest.yml`, whatever the version suffix (GitHub has no channel resolver in `PublishManager.getResolvedPublishConfig`).

## Release side

- `electron-builder.yml`: `publish: github` (owner and repo set, `releaseType: draft`) so the build writes `resources/app-update.yml` and `latest.yml`; `nsis.differentialPackage: true`, which also writes the `.blockmap`. Every electron-builder call gets `--publish never`: electron-builder must never upload anything itself (on CI it would otherwise publish by itself, with a warning).
- `release.yml`: the build job also uploads `latest.yml` and `Kepler-Setup-X.exe.blockmap` and fails if `latest.yml` is missing or names a different installer. The release job attaches them. The website's regex `^Kepler-Setup-.+\.exe$` still matches only the installer.
- An unsigned build has no signature check. `electron-updater` checks the download against the sha512 in `latest.yml`, which comes over HTTPS from the same release.

## The restart (Kepler's catch)

Claude Code, Claude Desktop and Codex run `Kepler.exe resources\kepler\kepler.js mcp` and the hooks from the install folder, and the detached worker runs from there too.

What the NSIS update does (electron-builder 26.18.1 templates, read for this note):

1. `CHECK_APP_RUNNING` (before anything is removed) finds every process whose path starts with the install folder, through PowerShell (`Get-CimInstance Win32_Process`), or `tasklist`/`taskkill /IM Kepler.exe` for the current user when PowerShell is unavailable. In update mode it waits 1.3 s, ends them, and force-kills those still running. **That includes Claude's `kepler mcp` processes and the worker**, since they are all `Kepler.exe`. A run on 2026-12-04 (architecture §6) confirmed this: a running installed `kepler mcp` was ended and the folder replaced.
2. The old uninstaller runs (`/S --updated`) and runs the same check again, so a hook or MCP process Claude started in between is ended too. It retries 5 times.
3. The new files are written and Kepler starts again (`--force-run`).

What can still go wrong, **not verified**: a `Kepler.exe` running **elevated** (Claude started as administrator). A per-user installer can't end it, and probably doesn't even see it: `Win32_Process.ExecutablePath` is usually empty for an elevated process queried from a non-elevated one, so step 1 may pass over it. The old uninstaller then can't move the locked files aside (`atomicRMDir` in update mode), puts the folder back and gives up after 5 tries; `handleUninstallResult` shows an "uninstall failed" message box (it has no silent default, so it may show even with `/S`) and the installer quits. Either way the old version stays whole and working, but Kepler doesn't reopen by itself; the next start offers the downloaded update again.

What the app does before handing over:

1. Stops checking.
2. Asks the back-end host to shut down: it stops its timers, ends the live worker and what it started, such as a `claude -p` summary (`taskkill /T`; its pid is in the worker lease; a killed worker's `running` jobs are queued again by the next drain), closes the database cleanly and exits. Main waits up to 5 s, then kills it.
3. Calls `quitAndInstall(true, true)`, unless an error arrived during the wait. If the installer can't be started, the back end is started again and Settings says what failed.

Claude's paths after an update: the install folder doesn't change. A per-user install always goes to `%LOCALAPPDATA%\Programs\Kepler`, there is no choice of folder (`allowToChangeInstallationDirectory: false`), and an update reuses the registered `InstallLocation`. So `Kepler.exe` and `resources\kepler\kepler.js` keep their paths, and every config, hook and plugin file keeps pointing at valid files. Settings → Claude already marks a connection "Needs reconnecting" when its `kepler.js` is missing or isn't the installed one. A test keeps the builder settings that hold the path stable.

What the user must do after an update: restart Claude Desktop (its `kepler mcp` was ended) and run `/mcp` → reconnect, or restart, in open Claude Code sessions. New Claude Code sessions are fine. Settings says this in the ready state.

## Privacy

Update checks are a third thing that leaves the PC (with summaries and the search model). The first check of each run, every manual check, and each download go to `logs\network.log`, so What leaves this PC lists them; the 4-hourly background checks after the first are not logged, to keep that list readable. Settings → What leaves this PC and the README say so.

## Code

- `src/shared/updates.ts`: no Electron. The state type, the reducer, `allowsPrerelease(version)` and the notice text. Unit-tested.
- `src/main/updates.ts`: wires `electron-updater` (loaded only when packaged), the timer, IPC (`kepler:update:*`) and the restart.
- `src/main/host.ts`: `shutdown()`, awaitable. Back end: a `shutdown` message for the host and `liveWorkerPid` in `jobs/state.ts`.
- Preload: `window.kepler.updates`. Renderer: `UpdateNotice` in the shell and the About section's update row.

## Not verified here

- A real update from one published release to the next. That needs two releases (and a stable build only sees stable ones).
- The silent update run against an elevated Claude process (see above).
