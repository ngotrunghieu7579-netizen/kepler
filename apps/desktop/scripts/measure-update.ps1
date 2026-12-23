# Times one Kepler update the way the app runs it: closes the Kepler window (as quitAndInstall
# does), starts the installer with the given arguments, and records what happens every 250 ms,
# with a screenshot every second, until the new Kepler window is up.
#
# It installs for real over %LOCALAPPDATA%\Programs\Kepler and opens the new Kepler on the real
# data folder: back the database up first. Pass the arguments as one string, as electron-updater
# does, from Windows PowerShell (Add-Type System.Drawing):
#   powershell -File measure-update.ps1 -Installer <Kepler-Setup.exe> -InstallerArgs "--updated --force-run" -Out <folder>
# <folder>\timeline.txt gets the events and a summary, <folder>\shots the screenshots.
param(
  [Parameter(Mandatory)] [string] $Installer,
  [Parameter(Mandatory)] [string] $InstallerArgs,
  [Parameter(Mandatory)] [string] $Out
)
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$ErrorActionPreference = 'Continue'
$inst = "$env:LOCALAPPDATA\Programs\Kepler\"
New-Item -ItemType Directory -Force "$Out\shots" | Out-Null
$events = [System.Collections.Generic.List[string]]::new()
$sw = [Diagnostics.Stopwatch]::new()
function Note($text) { $line = '{0,7:N2}s  {1}' -f $sw.Elapsed.TotalSeconds, $text; $events.Add($line); Write-Host $line }
function FromInstall { @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($inst, 'OrdinalIgnoreCase') }) }
function Shot($name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $small = New-Object System.Drawing.Bitmap $bmp, ([int]($b.Width / 2)), ([int]($b.Height / 2))
  $small.Save("$Out\shots\$name.png", [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); $small.Dispose()
}

# Before: what runs from the install folder (Claude's kepler mcp servers and the app).
$before = FromInstall
$bg = @($before | Where-Object { $_.MainWindowHandle -eq 0 } | ForEach-Object { $_.Id })
"before: $($before.Count) Memento processes ($($bg.Count) without a window): $($before | ForEach-Object { "$($_.Id)@$($_.StartTime.ToString('HH:mm:ss'))" })" | Tee-Object -Variable pre | Write-Host

# Close the window, as the app does before it hands over to the installer.
$sw.Start()
$win = @($before | Where-Object { $_.MainWindowHandle -ne 0 })
foreach ($p in $win) { [void]$p.CloseMainWindow() }
if ($win.Count) {
  $win | Wait-Process -Timeout 30 -ErrorAction SilentlyContinue
  Note "Memento window closed (was $($win.Id -join ','))"
}
Start-Sleep -Milliseconds 500

$sw.Restart()
$t0 = Get-Date
$proc = Start-Process -FilePath $Installer -ArgumentList $InstallerArgs -PassThru
Note "installer started: $(Split-Path $Installer -Leaf) $($InstallerArgs -join ' ')"
$lastTitle = $null; $installerDone = $false; $appUp = $false; $nextShot = 0.0; $n = 0
$bgGone = $false; $uninst = @{}
while ($sw.Elapsed.TotalSeconds -lt 360) {
  if (-not $installerDone) {
    $proc.Refresh()
    if ($proc.HasExited) { $installerDone = $true; Note "installer exited (code $($proc.ExitCode))" }
    else {
      $title = if ($proc.MainWindowHandle -ne 0) { "window: '$($proc.MainWindowTitle)'" } else { 'no window' }
      if ($title -ne $lastTitle) { Note "installer $title"; $lastTitle = $title }
    }
  }
  # The old version's uninstaller, run by the installer (electron-builder copies it to its temp folder).
  foreach ($u in Get-Process | Where-Object { $_.StartTime -gt $t0 -and $_.Path -and ($_.Path -match '\\(old-uninstaller|Un_A|Au_)\.exe$' -or $_.Path -match '\\Temp\\ns[^\\]+\\.*\.exe$') }) {
    if (-not $uninst.ContainsKey($u.Id)) { $uninst[$u.Id] = $u; Note "helper started: $($u.Path)" }
  }
  foreach ($id in @($uninst.Keys)) {
    if ($uninst[$id] -and -not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { Note "helper ended: $($uninst[$id].Path)"; $uninst[$id] = $null }
  }
  if (-not $bgGone -and $bg.Count) {
    $alive = @(Get-Process -Id $bg -ErrorAction SilentlyContinue)
    if ($alive.Count -eq 0) { $bgGone = $true; Note "all $($bg.Count) background Memento processes from before have ended" }
  }
  $new = FromInstall | Where-Object { $_.StartTime -gt $t0 -and $_.MainWindowHandle -ne 0 }
  if ($new -and -not $appUp) { $appUp = $true; Note "new Memento window up (pid $($new[0].Id), '$($new[0].MainWindowTitle)')"; Shot ('{0:D3}-app-up' -f $n); break }
  if ($sw.Elapsed.TotalSeconds -ge $nextShot -and -not $installerDone) { Shot ('{0:D3}' -f $n); $n++; $nextShot += 1.0 }
  Start-Sleep -Milliseconds 250
}
if (-not $appUp) { Note 'timed out waiting for the Memento window' }

# After: when the new files were written, and which processes from before survived.
$files = Get-ChildItem $inst -Recurse -File -Force
$written = $files | Where-Object { $_.CreationTime -gt $t0 } | Sort-Object CreationTime
$survivors = @(Get-Process -Id $bg -ErrorAction SilentlyContinue)
$summary = @(
  $pre,
  "install folder: $($files.Count) files, $([math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB)) MB"
  if ($written) { "files written into the install folder: {0} from {1:N1}s to {2:N1}s" -f $written.Count, ($written[0].CreationTime - $t0).TotalSeconds, ($written[-1].CreationTime - $t0).TotalSeconds }
  "background processes from before still running: $($survivors.Count) $($survivors.Id -join ',')"
  "screenshots: $n"
)
$summary | ForEach-Object { Write-Host $_ }
($events + '' + $summary) | Set-Content "$Out\timeline.txt"
