; Kepler's additions to electron-builder's NSIS installer and uninstaller (electron-builder.yml,
; nsis.include). Findings G-2 and G-21 of the beta audit.
;
; 1. "Kepler is running" names what to close and offers Retry. Kepler.exe runs as the window, and also,
;    acting as Node, as Claude's `kepler mcp` server and as the background worker. Any process started
;    from the install folder counts: one with a window is the Kepler window; the others mean a Claude
;    app (Claude Desktop, a Claude Code or Codex session) is using Kepler, or a summary is finishing.
; 2. Uninstalling first runs the app's own `kepler disconnect <client> --yes` for Claude Code, Claude
;    Desktop and Codex, so none of them is left pointing at a deleted Kepler.exe. Silent and best
;    effort: a failure never blocks the uninstall. Not when the uninstall is part of an update.
;    The disconnect honours KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG, KEPLER_CODEX_HOME, KEPLER_CLAUDE_BIN
;    and KEPLER_DATA_DIR from the environment, like the app.
; 3. The data folder (memories, projects, documents, backups) is kept, unless the person says yes
;    to "Also delete my memories?", which starts on No.
;
; No labels and no Var declarations: the macros may be inserted more than once. $R8 and $R9 are
; saved and put back. PowerShell variables are written $$ so NSIS leaves them alone.

!macro customCheckAppRunning
  Push $R9
  Push $R8
  ${Do}
    nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; $$p = @(Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) }); if (@($$p | Where-Object { $$_.MainWindowHandle -ne 0 }).Count -gt 0) { 'window' } elseif ($$p.Count -gt 0) { 'background' } else { 'none' }"`
    Pop $R8 ; the exit code
    Pop $R9 ; the output
    StrCpy $R9 $R9 6
    ${If} ${Silent}
      ${Break}
    ${EndIf}
    ${If} $R9 == "window"
      ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Kepler is open. Close the Kepler window, then choose Retry." IDRETRY`
        Quit
      ${EndIf}
    ${ElseIf} $R9 == "backgr"
      ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "A Claude app is using Kepler. Close Claude Desktop and any Claude Code or Codex sessions, then choose Retry.$\r$\n$\r$\nIf Kepler is finishing a summary in the background, it stops by itself within ten minutes." IDRETRY`
        Quit
      ${EndIf}
    ${Else}
      ${Break}
    ${EndIf}
  ${Loop}
  Pop $R8
  Pop $R9
!macroend

; electron-builder runs this before it removes the files (uninstaller.nsh), and keeps its own file
; removal (with the safe rename on updates): Kepler.exe and kepler.js are still there to disconnect.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $R9
    Push $R8
    ; KEPLER_DATA_DIR, when set, is passed on; otherwise the command uses %USERPROFILE%\Kepler.
    ReadEnvStr $R9 KEPLER_DATA_DIR
    ${If} $R9 != ""
      StrCpy $R9 ` --data-dir "$R9"`
    ${EndIf}
    ; Kepler.exe acts as Node with ELECTRON_RUN_AS_NODE, which the commands inherit. Each one is
    ; best effort: its exit code is read and dropped.
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")i'
    ${If} ${FileExists} "$INSTDIR\resources\kepler\kepler.js"
      DetailPrint "Disconnecting Kepler from Claude Code, Claude Desktop and Codex"
      nsExec::Exec `"$INSTDIR\Kepler.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect claude-code --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Kepler.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect claude-desktop --yes$R9`
      Pop $R8
      nsExec::Exec `"$INSTDIR\Kepler.exe" "$INSTDIR\resources\kepler\kepler.js" disconnect codex --yes$R9`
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
      ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete my memories?$\r$\n$\r$\nYes deletes Kepler's data folder, $R9, with every memory, project, document and backup in it. This can't be undone.$\r$\n$\r$\nNo keeps it, and Kepler opens it again if you install it later." IDYES`
        RMDir /r "$R9"
      ${EndIf}
    ${EndIf}
    Pop $R8
    Pop $R9
  ${EndIf}
!macroend

