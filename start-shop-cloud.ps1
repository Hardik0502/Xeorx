$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host "  YASH XEROX - SHOP BACKEND + CLOUDFLARE HTTPS TUNNEL LAUNCHER  " -ForegroundColor Green
Write-Host "================================================================" -ForegroundColor Green
Write-Host ""

# 1. Start Persistent Express + Socket.IO Server in a separate console or background job
$PortInUse = Get-NetTCPConnection -LocalPort 5000 -State Listen -ErrorAction SilentlyContinue
if (-not $PortInUse) {
  Write-Host "[1/3] Starting Yash Xerox Backend Server on http://localhost:5000 ..." -ForegroundColor Cyan
  Start-Process -FilePath "cmd.exe" -ArgumentList "/k cd /d `"$RootDir\server`" && title Yash Xerox Backend Server && node server.js"
  $Attempts = 0
  while ($Attempts -lt 30) {
    Start-Sleep -Seconds 1
    try {
      $resp = Invoke-WebRequest -Uri "http://127.0.0.1:5000/api/health" -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) { break }
    } catch {}
    $Attempts++
  }
} else {
  Write-Host "[1/3] Yash Xerox Backend Server already listening on port 5000." -ForegroundColor Green
}

# 2. Ensure Windows Printer Agent starts if already paired
$AgentCfg = Join-Path $RootDir "printer-agent\.agent-config.json"
if (Test-Path $AgentCfg) {
  Write-Host "[2/3] Starting Windows Printer Agent..." -ForegroundColor Cyan
  Start-Process -FilePath "cmd.exe" -ArgumentList "/k cd /d `"$RootDir\printer-agent`" && title Yash Xerox Printer Agent && node src/index.js"
} else {
  Write-Host "[2/3] Printer Agent not paired yet. After logging into Dashboard, run 'npm run pair:agent' in printer-agent/." -ForegroundColor Yellow
}

# 3. Locate or download official Cloudflare Tunnel binary (free, no account needed)
$CloudflaredCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
$CloudflaredExe = if ($CloudflaredCmd) { $CloudflaredCmd.Source } else { Join-Path $RootDir ".tools\cloudflared.exe" }

if (-not (Test-Path $CloudflaredExe)) {
  Write-Host "[3/3] Downloading official Cloudflare Tunnel client (one-time setup)..." -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path (Join-Path $RootDir ".tools") | Out-Null
  $DownloadUrl = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
  Invoke-WebRequest -Uri $DownloadUrl -OutFile $CloudflaredExe -UseBasicParsing
}

$TunnelLog = Join-Path $RootDir ".tools\cloudflared.log"
if (Test-Path $TunnelLog) { Remove-Item $TunnelLog -Force }

Write-Host "[3/3] Opening secure HTTPS Cloudflare Tunnel to http://127.0.0.1:5000 ..." -ForegroundColor Cyan
$TunnelProc = Start-Process -FilePath $CloudflaredExe -ArgumentList "tunnel --url http://127.0.0.1:5000 --no-autoupdate --logfile `"$TunnelLog`"" -PassThru -WindowStyle Minimized

$TunnelUrl = $null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  if (Test-Path $TunnelLog) {
    $LogText = Get-Content $TunnelLog -Raw -ErrorAction SilentlyContinue
    if ($LogText -match "https://[a-zA-Z0-9-]+\.trycloudflare\.com") {
      $TunnelUrl = $Matches[0]
      break
    }
  }
}

Write-Host ""
if ($TunnelUrl) {
  try { Set-Clipboard -Value $TunnelUrl } catch {}
  Write-Host "================================================================" -ForegroundColor Green
  Write-Host "  READY! YOUR LIVE SHOP BACKEND SERVER URL IS:                  " -ForegroundColor Green
  Write-Host "  $TunnelUrl" -ForegroundColor Yellow
  Write-Host "  (Automatically copied to your clipboard!)                      " -ForegroundColor Gray
  Write-Host ""
  Write-Host "  1. Open: https://xerox-lovat.vercel.app/yashxerox-dashboard    " -ForegroundColor White
  Write-Host "  2. Paste this URL in 'Shop Backend Server URL' and click Connect" -ForegroundColor White
  Write-Host "  3. Sign in with yashxerox@yashxerox.com                        " -ForegroundColor White
  Write-Host "  4. Customer direct link (for phones):                          " -ForegroundColor White
  Write-Host "     https://xerox-lovat.vercel.app/?backend=$TunnelUrl" -ForegroundColor Cyan
  Write-Host "================================================================" -ForegroundColor Green
  Write-Host ""
  Write-Host "Keep this window open while your Xerox shop is running. Press Ctrl+C to stop tunnel." -ForegroundColor Gray
  Wait-Process -Id $TunnelProc.Id
} else {
  Write-Host "Could not detect Cloudflare Tunnel URL automatically. Check $TunnelLog" -ForegroundColor Red
  Wait-Process -Id $TunnelProc.Id
}
