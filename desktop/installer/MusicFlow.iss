; Per-user Inno Setup installer script for MusicFlow Desktop (no admin required)
#define MyAppName "MusicFlow"
#define MyAppVersion "4.0.0"
#define MyAppExeName "MusicFlow.exe"
#define PortableDir "..\..\release\windows\portable"

[Setup]
AppId={{8E92D6B4-5C21-4F7D-8C2E-8B53E3E8C110}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=MusicFlow
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
PrivilegesRequired=lowest
OutputDir=..\..\release\windows
OutputBaseFilename=MusicFlow-Setup-{#MyAppVersion}
SetupIconFile=..\..\public\icons\musicflow.ico
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\{#MyAppExeName}
CloseApplications=yes

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#PortableDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Keep %LOCALAPPDATA%\MusicFlow user library/playlists unless the user removes it manually
Type: filesandordirs; Name: "{localappdata}\MusicFlow\logs"
