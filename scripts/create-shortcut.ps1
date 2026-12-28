# MusicFlow — Desktop shortcut installer
#
# 1. Builds desktop/MusicFlow.csproj into MusicFlow.exe (WebView2 native shell).
#    Falls back to start.bat if the .NET SDK is unavailable.
# 2. Creates "MusicFlow" shortcuts on the Desktop and Start Menu.

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrEmpty($ScriptDir)) { $ScriptDir = (Get-Location).Path }
$RootDir = Split-Path -Parent $ScriptDir

function Write-Step($msg) { Write-Host "  $msg" -ForegroundColor Gray }
function Write-Ok($msg)   { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [!]  $msg" -ForegroundColor Yellow }

Write-Host ""
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "  MusicFlow - Desktop Shortcut Installer" -ForegroundColor Cyan
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host ""

# ---------------------------------------------------------------- icon
$IconPath = Join-Path $RootDir 'public\icons\musicflow.ico'
$HaveIcon = Test-Path $IconPath
if (-not $HaveIcon) { Write-Warn "musicflow.ico missing - using a generic icon" }

# ---------------------------------------------------------------- compile
$DesktopProj  = Join-Path $RootDir 'desktop\MusicFlow.csproj'
$LauncherExe  = Join-Path $RootDir 'MusicFlow.exe'
$Compiled     = $false

$Dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if ($Dotnet -and (Test-Path $DesktopProj)) {
    Write-Step "Building MusicFlow Lite desktop app with dotnet..."
    if (Test-Path $LauncherExe) { Remove-Item $LauncherExe -Force -ErrorAction SilentlyContinue }

    $pubDir = Join-Path $RootDir 'desktop\out'
    $nugetCache = Join-Path $env:USERPROFILE '.nuget\packages'
    $pubArgs = @('publish', $DesktopProj, '-c', 'Release', '-r', 'win-x64', '-o', $pubDir)
    if (Test-Path $nugetCache) { $pubArgs += @('--source', $nugetCache) }

    $log = & $Dotnet $pubArgs 2>&1
    $builtExe = Join-Path $pubDir 'MusicFlow.exe'
    if ((Test-Path $builtExe) -and $LASTEXITCODE -eq 0) {
        Copy-Item $builtExe $LauncherExe -Force
        $Compiled = $true
        Write-Ok "MusicFlow.exe (Lite WebView2) built ($([math]::Round((Get-Item $LauncherExe).Length / 1MB, 2)) MB)"
    } else {
        Write-Warn "dotnet publish failed - falling back to start.bat"
        $log | ForEach-Object { Write-Host "       $_" -ForegroundColor DarkGray }
    }
} elseif (Test-Path $LauncherExe) {
    $Compiled = $true
    Write-Ok "Using existing MusicFlow.exe"
} else {
    Write-Warn "dotnet SDK not found - falling back to start.bat"
}

# ---------------------------------------------------------------- target
if ($Compiled) {
    $TargetPath = $LauncherExe
    $Arguments  = ''
} else {
    $TargetPath = Join-Path $RootDir 'start.bat'
    $Arguments  = ''
}

if (-not (Test-Path $TargetPath)) { throw "Launch target not found: $TargetPath" }

# ---------------------------------------------------------------- shortcut
$DesktopPath  = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopPath 'MusicFlow.lnk'

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath       = $TargetPath
$Shortcut.Arguments        = $Arguments
$Shortcut.WorkingDirectory = $RootDir
$Shortcut.Description      = 'MusicFlow - open and resume playback'
$Shortcut.WindowStyle      = if ($Compiled) { 1 } else { 7 }
if ($HaveIcon) { $Shortcut.IconLocation = "$IconPath,0" }
elseif ($Compiled) { $Shortcut.IconLocation = "$LauncherExe,0" }
else { $Shortcut.IconLocation = 'shell32.dll,168' }
$Shortcut.Save()

Write-Ok "Desktop shortcut created"

# Also drop one in the Start Menu so it is searchable and pinnable.
try {
    $StartMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'MusicFlow.lnk'
    $sm = $WshShell.CreateShortcut($StartMenu)
    $sm.TargetPath       = $TargetPath
    $sm.Arguments        = $Arguments
    $sm.WorkingDirectory = $RootDir
    $sm.Description      = 'MusicFlow - open and resume playback'
    $sm.WindowStyle      = if ($Compiled) { 1 } else { 7 }
    if ($HaveIcon) { $sm.IconLocation = "$IconPath,0" }
    $sm.Save()
    Write-Ok "Start Menu entry created (searchable, pinnable)"
} catch {
    Write-Warn "Could not create the Start Menu entry: $($_.Exception.Message)"
}

Write-Host ""
Write-Host "-------------------------------------------------------" -ForegroundColor DarkGray
Write-Host "  Launcher : $TargetPath" -ForegroundColor Gray
Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor Gray
Write-Host ""
Write-Host "  Double-click MusicFlow on your Desktop." -ForegroundColor White
Write-Host "  It opens in its own window and resumes the track you" -ForegroundColor White
Write-Host "  were last playing, from the second you left off." -ForegroundColor White
Write-Host "-------------------------------------------------------" -ForegroundColor DarkGray
Write-Host ""
