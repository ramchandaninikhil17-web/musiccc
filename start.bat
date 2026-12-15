@echo off
setlocal enabledelayedexpansion
title MusicFlow — Music Player v4.0.0-OLEDPro
cd /d "%~dp0"

echo ============================================================
echo   🎵  MusicFlow v4.0.0-OLEDPro — Premium Music Player
echo ============================================================
echo.

if exist "MusicFlow.exe" (
    echo [INFO] Launching MusicFlow Desktop App...
    start "" "%~dp0MusicFlow.exe"
    exit /b 0
)

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed or not in PATH!
    echo Please install Node.js (LTS) from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo [INFO] First time setup detected. Installing dependencies...
    call npm install --omit=dev
    if %errorlevel% neq 0 (
        echo [ERROR] npm install encountered an error.
        pause
        exit /b 1
    )
)

echo [INFO] Starting MusicFlow server...
node server.js
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] MusicFlow server stopped.
    pause
)
