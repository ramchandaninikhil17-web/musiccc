# 05 — Windows EXE fix prompt
```
Work in project/desktop/, project/MusicFlowLauncher.cs, project/launch-musicflow.ps1, project/start.bat, project/create-shortcut.ps1.
Read AUDIT_REPORT.md first.
GOAL: a one-click Windows app that needs NOTHING pre-installed (no Node.js, no .NET, no npm, no internet for first start).

1. Pick ONE launcher (desktop/ WinForms+WebView2) and delete the other two launchers after confirming nothing references them.
2. Make it self-contained: publish win-x64 self-contained (or ship the .NET runtime check), bundle a portable node.exe,
   yt-dlp.exe and ffmpeg.exe inside the app folder (resources/), remove the first-run `npm install` (ship node_modules or a
   bundled server build). Verify the WebView2 runtime exists; if not, run the Evergreen bootstrapper silently.
3. Paths: the server must store data in %LOCALAPPDATA%\MusicFlow (env MUSICFLOW_DATA_DIR), never next to the EXE (Program Files is
   read-only). Migrate an old ./data folder on first run.
4. Network: desktop starts the server with HOST=127.0.0.1 by default; add a tray toggle "Allow phones on my Wi-Fi" that restarts it
   on 0.0.0.0, shows the QR/URL, and is OFF by default. Tell the user about the Windows Firewall prompt.
5. Process hygiene: kill the node tree on every exit path (JobObject already exists — test crash, End Task, log-off, update).
   Replace empty `catch { }` with logging to %LOCALAPPDATA%\MusicFlow\logs\app.log (rotate 5 files).
6. Features: single-instance (exists — test), global media keys, minimize-to-tray option, start-with-Windows option, remember
   window size/position, high-DPI crispness, dark title bar, proper icon at all sizes, Settings -> "Check for updates" that
   downloads a signed installer and verifies SHA-256.
7. Installer: Inno Setup script (per-user install, no admin), Start-menu + optional desktop shortcut, clean uninstall (offer to keep user data).
   Output installer/MusicFlow-Setup-<version>.exe + .sha256. Note SmartScreen: explain code signing options.
8. Test on a clean Windows 10 and 11 VM: install, first start offline, play, close, reopen, uninstall.
DevTools must stay disabled in Release (already edited — keep it).
```
