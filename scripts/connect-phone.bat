@echo off
setlocal enabledelayedexpansion
title MusicFlow Phone Connector

set MF_PORT=3000
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "foreach($f in @(\"$env:LOCALAPPDATA\MusicFlow\runtime.json\", \"%~dp0..\data\runtime.json\")){if(Test-Path $f){try{(Get-Content $f -Raw | ConvertFrom-Json).port; break}catch{}}}" 2^>nul`) do set MF_PORT=%%P

echo.
echo ========================================================
echo   MusicFlow — Connect Android Phone to PC (Port %MF_PORT%)
echo ========================================================
echo.

echo [1] Your PC Wi-Fi / Local Network IP:
for /f "tokens=4" %%a in ('route print 0.0.0.0 ^| findstr 0.0.0.0 ^| findstr /v "0.0.0.0.*0.0.0.0"') do (
    echo     ==^> http://%%a:%MF_PORT%
)
echo.
echo     Note: On Windows Desktop, enable "Allow phones on my Wi-Fi" in the tray menu first.
echo.

echo [2] Checking USB Connection (adb reverse):
where adb >nul 2>&1
if %ERRORLEVEL% equ 0 (
    adb devices
    echo.
    echo     Forwarding PC localhost:%MF_PORT% to phone localhost:%MF_PORT%...
    adb reverse tcp:%MF_PORT% tcp:%MF_PORT%
    if %ERRORLEVEL% equ 0 (
        echo     [SUCCESS] USB port forwarded! Open http://127.0.0.1:%MF_PORT% on your phone.
    ) else (
        echo     [INFO] No USB device connected. Use Wi-Fi connection above.
    )
) else (
    echo     [INFO] ADB is not in PATH.
)

echo.
echo ========================================================
echo   APK Build Shortcuts:
echo   - Debug APK:   cd mobile\android-apk-lite ^&^& build.bat debug
echo   - Release APK: cd mobile\android-apk-lite ^&^& build.bat release
echo ========================================================
echo.
pause
