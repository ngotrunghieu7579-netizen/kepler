param([Parameter(Mandatory)][string]$InstallDir)

# Only the packaged stdio server. Leave windows, hooks, summaries and clients alone.
$scriptPath = Join-Path $InstallDir 'resources\kepler\kepler.js'
$argumentsPattern = '\s+"?' + [regex]::Escape($scriptPath) + '"?\s+"?mcp"?\s*$'
$servers = Get-CimInstance Win32_Process -Filter "Name='Memento.exe' OR Name='Kepler.exe'"
foreach ($server in $servers) {
    $expected = Join-Path $InstallDir $server.Name
    if ($server.ExecutablePath -ne $expected -or $server.CommandLine -notmatch $argumentsPattern) {
        continue
    }

    # Recheck the live process in case it exited during enumeration.
    $process = Get-Process -Id $server.ProcessId -ErrorAction SilentlyContinue
    if ($process -and $process.Path -eq $expected -and $process.MainWindowHandle -eq 0 -and
        [Math]::Abs(($process.StartTime - $server.CreationDate).TotalMilliseconds) -lt 1) {
        Stop-Process -InputObject $process -Force -ErrorAction SilentlyContinue
        Wait-Process -InputObject $process -Timeout 5 -ErrorAction SilentlyContinue
    }
}
