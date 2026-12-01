# Registers Yash Xerox Windows Printer Agent to start automatically when Windows boots/logs on.
$ErrorActionPreference = "Stop"

$AgentDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BatchPath = Join-Path $AgentDir "start-agent.bat"

if (-not (Test-Path $BatchPath)) {
  throw "Could not find $BatchPath"
}

$TaskName = "YashXeroxPrinterAgent"
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$BatchPath`"" -WorkingDirectory $AgentDir
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Days 3650)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Runs Yash Xerox Windows Printer Agent automatically so cloud print orders reach local USB and Wi-Fi printers." `
  -Force | Out-Null

Write-Host "Registered Windows startup task '$TaskName'. Starting agent now..." -ForegroundColor Green
Start-ScheduledTask -TaskName $TaskName
