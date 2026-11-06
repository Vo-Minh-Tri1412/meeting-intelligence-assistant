param([int]$Port = 8765)
$ErrorActionPreference = 'Stop'
$taskRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskPython = Join-Path $taskRoot '.venv/Scripts/python.exe'
$taskRuntime = Join-Path $taskRoot 'runtime/labeler'
$taskUrl = "http://127.0.0.1:$Port"
if (-not (Test-Path -LiteralPath $taskPython)) { throw 'Run uv sync --locked --group data first.' }
try {
    $taskExisting = Invoke-RestMethod -Uri "$taskUrl/api/catalog" -TimeoutSec 2
    if ($taskExisting.context_policy -eq 'prefix-through-anchor-v1') { Write-Output $taskUrl; exit 0 }
} catch { }
New-Item -ItemType Directory -Path $taskRuntime -Force | Out-Null
$taskProcess = Start-Process -FilePath $taskPython -ArgumentList @('-m','meeting_labeler.server','--port',"$Port") -WorkingDirectory $taskRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $taskRuntime 'server.stdout.log') -RedirectStandardError (Join-Path $taskRuntime 'server.stderr.log')
[System.IO.File]::WriteAllText((Join-Path $taskRuntime 'server.pid'), "$($taskProcess.Id)")
for ($taskAttempt = 0; $taskAttempt -lt 30; $taskAttempt++) {
    if ($taskProcess.HasExited) { throw 'Studio failed to start. Inspect runtime/labeler/server.stderr.log.' }
    try {
        $taskState = Invoke-RestMethod -Uri "$taskUrl/api/catalog" -TimeoutSec 2
        if ($taskState.context_policy -eq 'prefix-through-anchor-v1') { Write-Output $taskUrl; exit 0 }
    } catch { }
    Start-Sleep -Milliseconds 200
}
throw 'Studio is still starting. Inspect runtime/labeler/server.stderr.log.'
