param(
    [int]$Port = 8000,
    [string]$MongoDataDirectory,
    [switch]$SkipBuild,
    [switch]$FixtureMode,
    [switch]$LanOnly,
    [switch]$Detach,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$hostRuntime = Join-Path $projectRoot 'runtime\host'
$mongoRuntime = Join-Path $projectRoot 'runtime\mongodb'
$mongoData = if ($MongoDataDirectory) {
    [System.IO.Path]::GetFullPath($MongoDataDirectory)
} else {
    Join-Path $mongoRuntime 'data'
}
$cloudflaredDir = Join-Path $projectRoot 'runtime\tools\cloudflared'
$cloudflaredExe = Join-Path $cloudflaredDir 'cloudflared.exe'

New-Item -ItemType Directory -Path $hostRuntime -Force | Out-Null

function Stop-PidFile([string]$pidFile) {
    if (Test-Path -LiteralPath $pidFile) {
        $rawPid = (Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($rawPid -match '^\d+$') {
            Stop-Process -Id ([int]$rawPid) -Force -ErrorAction SilentlyContinue
        }
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }
}

if ($Stop) {
    Stop-PidFile (Join-Path $hostRuntime 'cloudflared.pid')
    Stop-PidFile (Join-Path $hostRuntime 'backend.pid')
    Remove-Item -LiteralPath (Join-Path $hostRuntime 'public_url.txt') -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped public tunnel and background Express host."
    exit 0
}

function Test-TcpPort([string]$targetHost, [int]$targetPort) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($targetHost, $targetPort, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(800, $false)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Find-MongodExe {
    $cmd = Get-Command mongod -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        'C:\Program Files\MongoDB\Server\*\bin\mongod.exe',
        (Join-Path $env:LOCALAPPDATA 'Packages\OpenAI.Codex_*\LocalCache\Local\MeetingIntelligence\tools\mongodb\*\*\bin\mongod.exe'),
        (Join-Path $projectRoot 'runtime\tools\mongodb\*\bin\mongod.exe')
    )
    foreach ($pattern in $candidates) {
        $found = Get-Item -Path $pattern -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
        if ($found) { return $found.FullName }
    }
    return $null
}

# 1. Build production frontend SPA if needed
$distIndex = Join-Path $projectRoot 'apps\frontend\dist\index.html'
if (-not $SkipBuild -or -not (Test-Path -LiteralPath $distIndex)) {
    Write-Host "[1/4] Building production frontend bundle (apps/frontend/dist)..."
    Push-Location $projectRoot
    try {
        & npm --prefix apps/frontend run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed with exit code $LASTEXITCODE." }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[1/4] Reusing existing frontend build at apps/frontend/dist."
}

if ($FixtureMode) {
    Write-Host "[2/4] Fixture mode enabled; skipping MongoDB."
} else {
    # 2. Ensure local MongoDB is running on 127.0.0.1:27017
    if (-not (Test-TcpPort '127.0.0.1' 27017)) {
        Write-Host "[2/4] Starting local MongoDB on 127.0.0.1:27017..."
        $mongodExe = Find-MongodExe
        if (-not $mongodExe) {
            throw "MongoDB is not listening on 127.0.0.1:27017 and mongod.exe was not found. Start MongoDB or set MONGO_URI in .env."
        }
        New-Item -ItemType Directory -Path $mongoData -Force | Out-Null
        $mongoLog = Join-Path $mongoRuntime 'mongod.log'
        # Start-Process joins ArgumentList into one command line on Windows.
        $mongoProc = Start-Process -FilePath $mongodExe -ArgumentList @(
            '--bind_ip', '127.0.0.1',
            '--port', '27017',
            '--dbpath', ('"' + $mongoData + '"'),
            '--logpath', ('"' + $mongoLog + '"'),
            '--logappend'
        ) -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru
        for ($i = 0; $i -lt 25; $i++) {
            if ($mongoProc.HasExited) { throw "MongoDB exited with code $($mongoProc.ExitCode). Check $mongoLog." }
            if (Test-TcpPort '127.0.0.1' 27017) { break }
            Start-Sleep -Milliseconds 300
        }
        if (-not (Test-TcpPort '127.0.0.1' 27017)) { throw "MongoDB did not start on port 27017. Check $mongoLog." }
        [System.IO.File]::WriteAllText((Join-Path $hostRuntime 'mongod.pid'), "$($mongoProc.Id)")
    } else {
        Write-Host "[2/4] MongoDB is online at 127.0.0.1:27017."
    }
}

# 3. Ensure single-port Express + Socket.IO server is running on $Port
if (-not (Test-TcpPort '127.0.0.1' $Port)) {
    Write-Host "[3/4] Starting single-port Express + WebRTC host on port $Port..."
    $previousFixtureMode = $env:DEV_NO_MONGO
    $previousRedisUrl = $env:REDIS_URL
    $env:PORT = "$Port"
    try {
        if ($FixtureMode) {
            $env:DEV_NO_MONGO = 'true'
            $env:REDIS_URL = ''
        }
        $backendProc = Start-Process -FilePath 'node' -ArgumentList @('apps/backend/app.js') `
            -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $hostRuntime 'backend.stdout.log') `
            -RedirectStandardError (Join-Path $hostRuntime 'backend.stderr.log')
    } finally {
        if ($null -eq $previousFixtureMode) { Remove-Item Env:DEV_NO_MONGO -ErrorAction SilentlyContinue }
        else { $env:DEV_NO_MONGO = $previousFixtureMode }
        if ($null -eq $previousRedisUrl) { Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue }
        else { $env:REDIS_URL = $previousRedisUrl }
    }
    [System.IO.File]::WriteAllText((Join-Path $hostRuntime 'backend.pid'), "$($backendProc.Id)")
    for ($i = 0; $i -lt 30; $i++) {
        if ($backendProc.HasExited) {
            throw "Backend exited unexpectedly. Check runtime/host/backend.stderr.log."
        }
        if (Test-TcpPort '127.0.0.1' $Port) { break }
        Start-Sleep -Milliseconds 300
    }
} else {
    Write-Host "[3/4] Express single-port server is online at http://localhost:$Port."
}

# Confirm that the running backend matches the requested data mode.
$fixtureStatus = try {
    (Invoke-WebRequest -Uri "http://127.0.0.1:$Port/user/fixture-accounts" -UseBasicParsing -TimeoutSec 5).StatusCode
} catch {
    if (-not $_.Exception.Response) { throw }
    [int]$_.Exception.Response.StatusCode
}
if ($FixtureMode -and $fixtureStatus -eq 404) {
    throw "The backend is running without fixture mode. Stop it and rerun with -FixtureMode."
}
if ($FixtureMode -and $fixtureStatus -ne 200) {
    throw "Unable to confirm fixture mode (fixture accounts endpoint returned HTTP $fixtureStatus)."
}
if (-not $FixtureMode -and $fixtureStatus -ne 404) {
    throw "The backend has fixture accounts enabled. Stop it before starting a normal host."
}

if ($FixtureMode) {
    $fixtureSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $loginBody = @{ emaildId = 'aaa@test.local'; password = 'aaa' } | ConvertTo-Json -Compress
    Invoke-WebRequest -Uri "http://127.0.0.1:$Port/user/login" -Method Post -ContentType 'application/json' `
        -Body $loginBody -WebSession $fixtureSession -UseBasicParsing -TimeoutSec 5 | Out-Null
    $meetingResponse = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/meeting/11111111-1111-4111-8111-111111111111/capture-mode" `
        -WebSession $fixtureSession -UseBasicParsing -TimeoutSec 5
    $fixtureMeeting = $meetingResponse.Content | ConvertFrom-Json
    if ($fixtureMeeting.mode -ne 'MULTITRACK') {
        throw "The running fixture meeting is not MultiTrack. Stop the old backend and restart with -FixtureMode."
    }
    Write-Host "[4/4] Fixture mode is local-only; public HTTPS tunnel is disabled."
    Write-Host "Fixture accounts: aaa@test.local / aaa, bbb@test.local / bbb, ccc@test.local / ccc"
    Write-Host "Fixture meeting: 11111111-1111-4111-8111-111111111111 (password: 123456)"
    Write-Host "Local URL: http://localhost:$Port"
    exit 0
}

if ($LanOnly) {
    Write-Host "[4/4] LAN-only mode ready: http://localhost:$Port"
    exit 0
}

# 4. Ensure cloudflared binary and launch HTTPS tunnel (required for remote WebRTC Camera/Mic)
New-Item -ItemType Directory -Path $cloudflaredDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $cloudflaredExe)) {
    Write-Host "[4/4] Downloading Cloudflare Tunnel binary (cloudflared.exe)..."
    Invoke-WebRequest `
        -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' `
        -OutFile $cloudflaredExe `
        -UseBasicParsing
}

Stop-PidFile (Join-Path $hostRuntime 'cloudflared.pid')
$cfErrLog = Join-Path $hostRuntime 'cloudflared.stderr.log'
$cfOutLog = Join-Path $hostRuntime 'cloudflared.stdout.log'
Remove-Item -LiteralPath $cfErrLog, $cfOutLog -Force -ErrorAction SilentlyContinue

Write-Host "[4/4] Opening public HTTPS tunnel to http://127.0.0.1:$Port..."
$cfProc = Start-Process -FilePath $cloudflaredExe -ArgumentList @(
    'tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port"
) -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput $cfOutLog `
  -RedirectStandardError $cfErrLog
[System.IO.File]::WriteAllText((Join-Path $hostRuntime 'cloudflared.pid'), "$($cfProc.Id)")

$publicUrl = $null
for ($i = 0; $i -lt 60; $i++) {
    if ($cfProc.HasExited) {
        throw "cloudflared exited unexpectedly. Inspect runtime/host/cloudflared.stderr.log."
    }
    if (Test-Path -LiteralPath $cfErrLog) {
        $raw = Get-Content -LiteralPath $cfErrLog -Raw -ErrorAction SilentlyContinue
        if ($raw -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
            $publicUrl = $Matches[0]
            break
        }
    }
    Start-Sleep -Milliseconds 500
}

if (-not $publicUrl) {
    throw "Timed out waiting for trycloudflare.com URL. Inspect runtime/host/cloudflared.stderr.log."
}

[System.IO.File]::WriteAllText((Join-Path $hostRuntime 'public_url.txt'), $publicUrl)
Write-Host ""
Write-Host "================================================================"
Write-Host " Meeting Intelligence Self-Hosted Server Is LIVE"
Write-Host " Local URL  : http://localhost:$Port"
Write-Host " Public URL : $publicUrl"
Write-Host " Stop Host  : .\scripts\start_public_host.ps1 -Stop"
Write-Host "================================================================"

if (-not $Detach) {
    Write-Host "Press Ctrl+C to close this tunnel session..."
    try {
        Wait-Process -Id $cfProc.Id
    } finally {
        Stop-PidFile (Join-Path $hostRuntime 'cloudflared.pid')
    }
}
