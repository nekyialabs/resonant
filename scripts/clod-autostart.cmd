@echo off
rem Starts Resonant under PM2. The "Resonant" scheduled task runs this when you log in to
rem Windows (scripts\install-autostart.ps1 sets that up).
rem
rem   clod-autostart.cmd [path\to\pm2.cmd] [--fresh]
rem
rem It starts from ecosystem.config.cjs rather than "pm2 resurrect", because the
rem saved list keeps the environment of whichever shell last ran pm2. If that was a
rem Claude Code session, Resonant would inherit its settings (CLAUDECODE, session ids
rem and so on). A task started by Windows has a clean login environment.
rem --fresh stops a running PM2 first, so it restarts in that clean environment.

setlocal
cd /d "%~dp0.."
set "PM2=%~1"
if "%PM2%"=="" set "PM2=pm2"
if not exist data mkdir data
set "LOG=data\autostart.log"

echo [%date% %time%] starting Resonant >> "%LOG%"
if /i "%~2"=="--fresh" call "%PM2%" kill >> "%LOG%" 2>&1
call "%PM2%" start ecosystem.config.cjs >> "%LOG%" 2>&1
call "%PM2%" save --force >> "%LOG%" 2>&1
echo [%date% %time%] done >> "%LOG%"
endlocal
