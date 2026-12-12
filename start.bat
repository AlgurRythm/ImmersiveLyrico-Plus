@echo off
title ImmersiveLyrico+ Launcher
cd /d "%~dp0"

rem ---- Ask the bridge from last time to stop itself (no process is killed) ----
rem Its window closes by itself when it stops. Older bridges do not have this request; then the
rem wait below times out and you can close that window by hand.
curl.exe -s --max-time 2 -X POST http://127.0.0.1:8765/api/shutdown >nul 2>&1

rem ---- Wait until the port is free (about 10 seconds at most) ----
set /a TRIES=0
:waitfree
curl.exe -s --max-time 1 http://127.0.0.1:8765/api/state >nul 2>&1
if errorlevel 1 goto freed
set /a TRIES+=1
if %TRIES% GEQ 20 goto stuck
ping -n 1 -w 500 127.0.0.1 >nul
goto waitfree
:stuck
echo The previous ImmersiveLyrico+ window did not stop. Close it by hand; this will carry on.
:freed

title ImmersiveLyrico+ Bridge
echo Installing the packages this app needs (only the first time does anything)...
python -m pip install -r "Data\requirements.txt"
if errorlevel 1 (
    echo.
    echo Installation failed. Check your internet connection and the messages above.
    pause
    exit /b 1
)
echo.
echo Starting the bridge. Open http://127.0.0.1:8765/ in your browser.
echo Running this file again stops this bridge, and this window closes.
echo.
python "Code\bridge.py"
rem The window closes when the bridge stops. Only a crash keeps it open, so the error can be read.
if errorlevel 1 pause
exit /b
