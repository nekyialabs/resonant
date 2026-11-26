# Makes Clod start when you log in to Windows, by registering a scheduled task
# named "Clod" that runs scripts\clod-autostart.cmd. Run it once:
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
#
# Remove it again with:  Unregister-ScheduledTask -TaskName Clod -Confirm:$false
# Start it by hand with: Start-ScheduledTask -TaskName Clod

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$script = Join-Path $root 'scripts\clod-autostart.cmd'

$pm2 = (Get-Command pm2.cmd -ErrorAction SilentlyContinue).Source
if (-not $pm2) { $pm2 = (Get-Command pm2 -ErrorAction Stop).Source }

$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"`"$script`" `"$pm2`"`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# Runs as you, only while you're logged in, with normal (not admin) rights.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -StartWhenAvailable

Register-ScheduledTask -TaskName 'Clod' -Description 'Start Clod (web UI for Claude Code) under PM2 at logon' `
  -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

Write-Output "Registered the 'Clod' task: runs $script at logon with $pm2"
