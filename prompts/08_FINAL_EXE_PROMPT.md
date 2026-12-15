# 08 — FINAL "perfect EXE" prompt (DRAFT — send me your updated zip and I will tailor it)
```
You are releasing MusicFlow for Windows as a one-click installer.
Pre-conditions: prompts 01, 02, 05 are done and tests are green.

Do, in order, and report after each step:
1. `dotnet publish -c Release -r win-x64 --self-contained` for desktop/ with trimming only if startup tests still pass.
2. Assemble the app folder: MusicFlow.exe, portable node.exe, server files (production deps only), yt-dlp.exe, ffmpeg.exe,
   public/, version.json. Verify nothing writes inside the install folder (run with Process Monitor or a read-only folder test).
3. Build the Inno Setup installer (per-user, no admin). Add WebView2 runtime check/bootstrapper.
4. Test on a CLEAN Windows 10 and 11 VM with no Node/.NET/Chrome extras: install -> first launch offline -> search -> play -> close ->
   reopen -> "Allow phones" toggle on/off -> update check -> uninstall (data kept/removed option).
5. Kill tests: End Task on MusicFlow.exe, Task Manager kill of the tray app, log off, power loss during user-data write -> no orphan node.exe,
   no corrupted userData.json, next start recovers from backup.
6. Security checks: server only on 127.0.0.1 by default, DevTools off, no secrets in the folder, installer + exe signed (or document unsigned + SmartScreen steps).
7. Produce: installer/MusicFlow-Setup-<version>.exe, .sha256, BUILD_REPORT.md with the test matrix and known issues.
```
