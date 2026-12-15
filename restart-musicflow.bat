@echo off
setlocal
title MusicFlow - Restart
cd /d "%~dp0"

echo ============================================================
echo   Restarting MusicFlow (v4.0.0-OLEDPro)
echo ============================================================
echo.

echo [1/3] Stopping any MusicFlow desktop window...
taskkill /IM MusicFlow.exe /F >nul 2>nul

echo [2/3] Stopping only the MusicFlow server.js node process...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'server\.js' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

timeout /t 2 /nobreak >nul

echo [3/3] Starting MusicFlow fresh...
if exist "MusicFlow.exe" (
    start "" "%~dp0MusicFlow.exe"
) else (
    start "" cmd /c "node server.js"
)

echo.
echo Done. MusicFlow is starting.
timeout /t 4 /nobreak >nul
exit /b 0
