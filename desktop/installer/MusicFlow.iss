; Per-user Inno Setup installer script for MusicFlow Desktop (no admin required)
#define MyAppName "MusicFlow"
#define MyAppVersion "4.0.0"
#define MyAppExeName "MusicFlow.exe"

[Setup]
AppId={{8E92D6B4-5C21-4F7D-8C2E-8B53E3E8C110}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=MusicFlow
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
PrivilegesRequired=lowest
OutputDir=..\..\installer
OutputBaseFilename=MusicFlow-Setup-{#MyAppVersion}
SetupIconFile=..\..\public\icons\musicflow.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\{#MyAppExeName}

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\out\MusicFlow.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\server.js"; DestDir: "{app}\resources"; Flags: ignoreversion
Source: "..\..\version.json"; DestDir: "{app}\resources"; Flags: ignoreversion
Source: "..\..\package.json"; DestDir: "{app}\resources"; Flags: ignoreversion
Source: "..\..\lib\*"; DestDir: "{app}\resources\lib"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\public\*"; DestDir: "{app}\resources\public"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\node_modules\*"; DestDir: "{app}\resources\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs
; Optional bundled binaries if staged prior to compiling installer:
Source: "..\..\node.exe"; DestDir: "{app}\resources"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\..\yt-dlp.exe"; DestDir: "{app}\resources"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\..\ffmpeg.exe"; DestDir: "{app}\resources"; Flags: ignoreversion skipifsourcedoesntexist

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Keep %LOCALAPPDATA%\MusicFlow user library/playlists unless the user removes it manually
Type: filesandordirs; Name: "{localappdata}\MusicFlow\logs"
