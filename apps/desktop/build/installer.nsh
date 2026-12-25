; Memento's additions to electron-builder's NSIS installer and uninstaller (electron-builder.yml,
; nsis.include). Findings G-2 and G-21 of the beta audit, and the update fixes of 2026-12-17.
;
; 1. Memento.exe runs as the window, and also, acting as Node, as Claude's `kepler mcp` server and as
;    the background worker. Any process started from the install folder counts: one with a window is
;    the Memento window; the others mean a Claude app (Claude Desktop, a Claude Code or Codex session)
;    is using Memento, or a summary is finishing.
;    - An update (Restart in Memento: `--updated`) or a silent install ends them all, as
;      electron-builder's own check would: the click on Restart is the consent, and a `kepler mcp`
;      left running would go on serving the old version's code. Only one that can't be ended (one
;      started as administrator) is asked about, with Retry; a silent run goes on without asking.
;    - Manual installs stop only Memento MCP servers before checking for remaining processes.
;      Manual uninstalls keep the original check.
; 2. Uninstalling first runs the app's own `kepler disconnect <client> --yes` for Claude Code, Claude
;    Desktop, Codex, Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed, so none of them is left
;    pointing at a deleted Memento.exe. Silent and best effort: a failure never blocks the uninstall.
;    Not when the uninstall is part of an update. The disconnect honours KEPLER_CLAUDE_HOME,
;    KEPLER_DESKTOP_CONFIG, KEPLER_CODEX_HOME, KEPLER_CLAUDE_BIN, KEPLER_AGENTS_HOME and
;    KEPLER_DATA_DIR from the environment, like the app.
; 3. The data folder (memories, projects, documents, backups) is kept, unless the person says yes
;    to "Also delete my memories?", which starts on No.
; 4. An update shows only the progress bar: electron-builder already skips the licence and folder
;    pages when `--updated`, customInstallMode below skips the install-mode page, and the Finish
;    page below skips itself and opens Memento again. Installing by hand
;    keeps the Finish page with "Run Memento".
; 5. A fresh install downloads the local search model before the Finish page
;    (customInstall), so the app opens with it; the app installs it if it is still missing.
;
; No labels and no Var declarations: the macros may be inserted more than once (customFinishPage,
; which defines functions, only once: the installer's page list). $R8 and $R9 are saved and put
; back (and $R7 in customCheckAppRunning). PowerShell variables are written $$ so NSIS leaves them alone.

!macro customCheckAppRunning
  !insertmacro keplerKeepOnTop
  Push $R9
  Push $R8
  Push $R7
  ; The 64-bit PowerShell: this installer is a 32-bit program, whose $SYSDIR is SysWOW64, and a 32-bit
  ; PowerShell can't read a 64-bit process's path, so it saw no Memento.exe at all (found 2026-12-17).
  ; Sysnative is how a 32-bit program reaches the 64-bit System32.
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R7 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${Else}
    StrCpy $R7 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  ${If} ${Silent}
  ${OrIf} ${isUpdated}
    ${Do}
      ; A window gets up to 5 s to close by itself (Memento quits as the installer starts); then every
      ; process from the install folder is ended, and the check waits up to 10 s until they are gone.
      ; "left" means one is still running (started as administrator: this installer can't end it).
      nsExec::ExecToStack `"$R7" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; $$f = { @(Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) }) }; $$p = & $$f; if ($$p.Count -gt 0) { $$p | Where-Object { $$_.MainWindowHandle -ne 0 } | Wait-Process -Timeout 5 -ErrorAction SilentlyContinue; $$p = & $$f; $$p | Stop-Process -Force -ErrorAction SilentlyContinue; $$p | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue }; if ((& $$f).Count -gt 0) { 'left' } else { 'none' }"`
      Pop $R8 ; the exit code
      Pop $R9 ; the output
      StrCpy $R9 $R9 4
      ${If} $R9 != "left"
      ${OrIf} ${Silent}
        ${Break}
      ${EndIf}
      ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Memento couldn't close a program that is using it, probably one started as administrator. Close Claude Desktop and any Claude Code or Codex sessions, then choose Retry." IDRETRY`
        Quit
      ${EndIf}
    ${Loop}
  ${Else}
    !ifndef BUILD_UNINSTALLER
      InitPluginsDir
      File "/oname=$PLUGINSDIR\stop-mcp.ps1" "${BUILD_RESOURCES_DIR}\stop-mcp.ps1"
    !endif
    ${Do}
      !ifndef BUILD_UNINSTALLER
        nsExec::Exec `"$R7" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-mcp.ps1" "$INSTDIR"`
        Pop $R8
      !endif
      nsExec::ExecToStack `"$R7" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; $$p = @(Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) }); if (@($$p | Where-Object { $$_.MainWindowHandle -ne 0 }).Count -gt 0) { 'window' } elseif ($$p.Count -gt 0) { 'background' } else { 'none' }"`
      Pop $R8 ; the exit code
      Pop $R9 ; the output
      StrCpy $R9 $R9 6
      ${If} $R9 == "window"
        ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Memento is open. Close the Memento window, then choose Retry." IDRETRY`
          Quit
        ${EndIf}
      ${ElseIf} $R9 == "backgr"
        ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Memento is still running in the background. Wait for any summaries to finish or disconnect Memento in your coding agent, then choose Retry." IDRETRY`
          Quit
        ${EndIf}
      ${Else}
        ${Break}
      ${EndIf}
    ${Loop}
  ${EndIf}
  Pop $R7
  Pop $R8
  Pop $R9
!macroend

; An update's progress window stays above other windows until Memento opens again, so the person
; sees what replaced Memento's window. Windows refuses to bring a window to the front unless the
; program in front started it (2026-12-17: it opened behind T3 Code), but it lets any program put
; its own window on top: HWND_TOPMOST (-1), without moving, sizing or taking the focus (0x13).
; MUI calls this from .onGUIInit; the function is in customHeader, where LogicLib is loaded.
; Set twice, when the window is made and again as the progress starts (customCheckAppRunning):
; tested 2026-12-17, the first call alone sometimes didn't hold.
!macro keplerKeepOnTop
  !ifndef BUILD_UNINSTALLER
    ${If} ${isUpdated}
    ${AndIfNot} ${Silent}
      System::Call "user32::SetWindowPos(p $HWNDPARENT, p -1, i 0, i 0, i 0, i 0, i 0x13)"
      BringToFront
    ${EndIf}
  !endif
!macroend
!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT keplerGuiInit
!endif
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function keplerGuiInit
      !insertmacro keplerKeepOnTop
    FunctionEnd
  !endif
!macroend

; An update keeps the install it replaces (per user) without showing "Who should this application
; be installed for?": electron-builder skips that page only for /currentuser or /allusers, which
; electron-updater doesn't pass. multiUserUi.nsh reads $isForceCurrentInstall right after this.
!macro customInstallMode
  ${If} ${isUpdated}
    StrCpy $isForceCurrentInstall "1"
  ${EndIf}
!macroend

; The installer's last page (assistedInstaller.nsh inserts it in place of its own). Installing by
; hand: the usual Finish page with "Run Memento". An update: the page skips itself, so the progress
; bar is all the person sees, and Memento opens again (`--force-run`, which electron-updater passes;
; electron-builder itself starts the app only after a silent assisted install).
!macro customFinishPage
  Function keplerStartApp
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function keplerFinishPre
    ${If} ${isUpdated}
      ${If} ${isForceRun}
        HideWindow
        Call keplerStartApp
      ${EndIf}
      ; Abort in the last page's pre function ends the installer without showing the page.
      Abort
    ${EndIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "keplerStartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE keplerFinishPre
  !insertmacro MUI_PAGE_FINISH
!macroend

; electron-builder runs this before it removes the files (uninstaller.nsh), and keeps its own file
; removal (with the safe rename on updates): Memento.exe and kepler.js are still there to disconnect.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $R9
    Push $R8
    ; KEPLER_DATA_DIR, when set, is passed on; otherwise the command uses %USERPROFILE%\Kepler.
    ReadEnvStr $R9 KEPLER_DATA_DIR
    ${If} $R9 != ""
      StrCpy $R9 ` --data-dir "$R9"`
    ${EndIf}
    ; Memento.exe acts as Node with ELECTRON_RUN_AS_NODE, which the commands inherit. Each one is
    ; best effort: its exit code is read and dropped.
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")i'
    ${If} ${FileExists} "$INSTDIR\resources\kepler\kepler.js"
      DetailPrint "Disconnecting Memento from your coding agents"
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect claude-code --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect claude-desktop --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect codex --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect cursor --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect copilot --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect gemini-cli --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect antigravity --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect zed --yes$R9`
      Pop $R8
    ${EndIf}
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "")i'

    ; The data folder stays unless the person says otherwise; the question starts on No.
    ReadEnvStr $R9 KEPLER_DATA_DIR
    ${If} $R9 == ""
      StrCpy $R9 "$PROFILE\Kepler"
    ${EndIf}
    ${IfNot} ${Silent}
    ${AndIf} ${FileExists} "$R9\kepler.db"
      ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete my memories?$\r$\n$\r$\nYes deletes Memento's data folder, $R9, with every memory, project, document and backup in it. This can't be undone.$\r$\n$\r$\nNo keeps it, and Memento opens it again if you install it later." IDYES`
        RMDir /r "$R9"
      ${EndIf}
    ${EndIf}
    Pop $R8
    Pop $R9
  ${EndIf}
!macroend


; Previously connected agents launch the old absolute path with ELECTRON_RUN_AS_NODE.
; Link to this version on each install, falling back to a copy on filesystems without links.
!macro customInstall
  Push $0
  System::Call 'kernel32::CreateHardLinkW(w "$INSTDIR\Kepler.exe", w "$INSTDIR\Memento.exe", p 0) i .r0'
  ${If} $0 == 0
    System::Call 'kernel32::CopyFileW(w "$INSTDIR\Memento.exe", w "$INSTDIR\Kepler.exe", i 0) i .r0'
    ${If} $0 == 0
      DetailPrint "Could not create the previous agent launch path. Reconnect agents from Memento settings."
    ${EndIf}
  ${EndIf}
  Pop $0

  ; The local search model (about 130 MB) downloads now, from Hugging Face, so Memento has it on
  ; first launch: `kepler model install` prints a line per step into the installer's details. Not on
  ; an update: an update keeps the model, and the app puts it back if it is missing. Best effort:
  ; offline, the app downloads it itself when it opens.
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\resources\kepler\kepler.js"
    Push $0
    DetailPrint "Downloading Memento's local search model"
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")i'
    nsExec::ExecToLog `"$INSTDIR\Memento.exe" "$INSTDIR\resources\kepler\kepler.js" model install`
    Pop $0 ; the exit code: 1 means the app finishes the download itself
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "")i'
    Pop $0
  ${EndIf}
!macroend
