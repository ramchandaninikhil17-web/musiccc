using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Http;
using System.Text.RegularExpressions;

namespace MusicFlowLite;

internal sealed class ServerStartResult
{
    public int Port { get; init; }
    public bool OwnedByUs { get; init; }
    public string AppDir { get; init; } = string.Empty;
}

internal sealed class ServerManager : IDisposable
{
    private const int FirstPort = 3000;
    private const int LastPort = 3010;
    private const int StartupTimeoutMs = 30000;

    private static readonly HttpClient HealthClient = new(new SocketsHttpHandler
    {
        UseProxy = false,
        ConnectTimeout = TimeSpan.FromMilliseconds(350),
        PooledConnectionLifetime = TimeSpan.FromSeconds(10)
    })
    {
        Timeout = TimeSpan.FromMilliseconds(550)
    };

    private static readonly string ConfigDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MusicFlowLite");

    private static readonly string SavedAppDirFile = Path.Combine(ConfigDir, "app_dir.txt");

    private JobObject? _job;
    private Process? _serverProcess;
    private readonly ConcurrentQueue<string> _recentLogs = new();
    private bool _ownedServer;
    private CancellationTokenSource? _watchdogCts;
    private int _unexpectedRestartCount;
    private const int MaxWatchdogRestarts = 4;
    private readonly SemaphoreSlim _restartGate = new(1, 1);

    public event Action<int>? ServerRecovered;
    public event Action<string>? ServerFailed;

    public string? CurrentAppDir { get; private set; }
    public int CurrentPort { get; private set; }
    public bool AllowLanAccess { get; set; }
    public bool OwnsServer => _ownedServer && _serverProcess != null && !_serverProcess.HasExited;

    public string? ResolveAppDirectory(bool promptIfMissing = true)
    {
        var candidates = new List<string?>
        {
            AppContext.BaseDirectory,
            Path.Combine(AppContext.BaseDirectory, "resources"),
            Environment.CurrentDirectory
        };

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (int i = 0; i < 5 && dir != null; i++, dir = dir.Parent)
        {
            candidates.Add(dir.FullName);
        }

        if (File.Exists(SavedAppDirFile))
        {
            try
            {
                candidates.Add(File.ReadAllText(SavedAppDirFile).Trim());
            }
            catch (Exception ex)
            {
                AppLogger.Warn("Failed reading saved app_dir.txt", ex);
            }
        }

        foreach (string? candidate in candidates)
        {
            if (IsValidAppDir(candidate))
            {
                string full = Path.GetFullPath(candidate!);
                RememberAppDir(full);
                CurrentAppDir = full;
                return full;
            }
        }

        if (!promptIfMissing) return null;

        using var dialog = new FolderBrowserDialog
        {
            Description = "Select your MusicFlow folder (containing server.js)",
            UseDescriptionForTitle = true,
            ShowNewFolderButton = false
        };

        if (dialog.ShowDialog() == DialogResult.OK && IsValidAppDir(dialog.SelectedPath))
        {
            string full = Path.GetFullPath(dialog.SelectedPath);
            RememberAppDir(full);
            CurrentAppDir = full;
            return full;
        }

        return null;
    }

    private static bool IsValidAppDir(string? path)
    {
        return !string.IsNullOrWhiteSpace(path)
            && Directory.Exists(path)
            && File.Exists(Path.Combine(path, "server.js"));
    }

    private static void RememberAppDir(string appDir)
    {
        try
        {
            Directory.CreateDirectory(ConfigDir);
            File.WriteAllText(SavedAppDirFile, appDir);
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Failed saving app_dir.txt", ex);
        }
    }

    private static void MigrateLegacyDataIfNeeded(string appDir)
    {
        try
        {
            Directory.CreateDirectory(AppLogger.DataDir);
            string legacyFile = Path.Combine(appDir, "data", "userData.json");
            string targetFile = Path.Combine(AppLogger.DataDir, "userData.json");
            if (File.Exists(legacyFile) && !File.Exists(targetFile))
            {
                File.Copy(legacyFile, targetFile);
                AppLogger.Info($"Migrated legacy userData.json to {targetFile}");
            }
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Legacy userData migration skipped", ex);
        }
    }

    public async Task<ServerStartResult> EnsureRunningAsync(
        string appDir,
        Action<string> onStatus,
        CancellationToken ct = default)
    {
        CurrentAppDir = appDir;
        MigrateLegacyDataIfNeeded(appDir);

        onStatus("Checking local engine...");
        int existingPort = await FindRunningServerAsync(appDir, ct);
        if (existingPort != 0)
        {
            CurrentPort = existingPort;
            _ownedServer = false;
            return new ServerStartResult { Port = existingPort, OwnedByUs = false, AppDir = appDir };
        }

        if (!Directory.Exists(Path.Combine(appDir, "node_modules")))
        {
            onStatus("First-time setup: installing dependencies...");
            await RunNpmInstallAsync(appDir, ct);
        }

        string nodeExe = FindNodeExecutable(appDir);
        onStatus("Starting MusicFlow audio engine...");

        while (_recentLogs.TryDequeue(out _)) { }
        _job ??= new JobObject();

        // Ensure no lingering process from an earlier failed attempt remains
        StopOwnedServer();

        var psi = new ProcessStartInfo
        {
            FileName = nodeExe,
            Arguments = "--max-old-space-size=256 server.js",
            WorkingDirectory = appDir,
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        psi.Environment["NODE_NO_WARNINGS"] = "1";
        psi.Environment["NODE_ENV"] = "production";
        psi.Environment["MUSICFLOW_LITE_DESKTOP"] = "1";
        psi.Environment["MUSICFLOW_DATA_DIR"] = AppLogger.DataDir;
        psi.Environment["HOST"] = AllowLanAccess ? "0.0.0.0" : "127.0.0.1";
        string bundledFfmpeg = Path.Combine(appDir, "ffmpeg.exe");
        if (!File.Exists(bundledFfmpeg))
        {
            bundledFfmpeg = Path.Combine(AppContext.BaseDirectory, "ffmpeg.exe");
        }
        if (File.Exists(bundledFfmpeg))
        {
            psi.Environment["FFMPEG_PATH"] = bundledFfmpeg;
        }

        Process proc;
        try
        {
            proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start Node.js process.");
        }
        catch (Exception ex)
        {
            AppLogger.Error("Failed starting Node.js", ex);
            throw new InvalidOperationException(
                $"Could not launch Node.js ({nodeExe}).\nMake sure Node.js >= 18 is installed.\n\nDetails: {ex.Message}", ex);
        }

        _serverProcess = proc;
        _ownedServer = true;
        if (!_job.TryAssignProcess(proc))
        {
            AppLogger.Warn($"Could not assign Node.js PID {proc.Id} to JobObject");
        }

        proc.OutputDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) AppendLog(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) AppendLog(e.Data); };
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        try
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < StartupTimeoutMs)
            {
                ct.ThrowIfCancellationRequested();

                if (proc.HasExited)
                {
                    string logs = string.Join(Environment.NewLine, _recentLogs);
                    throw new InvalidOperationException(
                        $"MusicFlow server exited unexpectedly (code {proc.ExitCode}).\n\n{logs}".Trim());
                }

                int port = await FindRunningServerAsync(appDir, ct);
                if (port != 0)
                {
                    CurrentPort = port;
                    _unexpectedRestartCount = 0;
                    StartWatchdog(appDir);
                    return new ServerStartResult { Port = port, OwnedByUs = true, AppDir = appDir };
                }

                await Task.Delay(75, ct);
            }

            string timeoutLogs = string.Join(Environment.NewLine, _recentLogs);
            throw new TimeoutException(
                $"MusicFlow server did not respond within {StartupTimeoutMs / 1000}s.\n\n{timeoutLogs}".Trim());
        }
        catch
        {
            StopOwnedServer();
            throw;
        }
    }

    private void StartWatchdog(string appDir)
    {
        StopWatchdog();
        var cts = new CancellationTokenSource();
        _watchdogCts = cts;
        var token = cts.Token;

        _ = Task.Run(async () =>
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    await Task.Delay(5000, token);
                }
                catch (OperationCanceledException)
                {
                    break;
                }

                if (!_ownedServer || _serverProcess == null) continue;
                bool dead = false;
                try { dead = _serverProcess.HasExited; } catch { dead = true; }
                if (!dead && CurrentPort > 0)
                {
                    bool healthy = await IsMusicFlowOnAsync(CurrentPort, token);
                    if (!healthy)
                    {
                        await Task.Delay(1500, token);
                        healthy = await IsMusicFlowOnAsync(CurrentPort, token);
                        if (!healthy)
                        {
                            dead = true; // hung or exited process
                        }
                    }
                }
                if (!dead) continue;

                if (!await _restartGate.WaitAsync(0, token)) continue;
                try
                {
                    if (_unexpectedRestartCount >= MaxWatchdogRestarts)
                    {
                        AppLogger.Error($"Audio engine watchdog exhausted {MaxWatchdogRestarts} restarts.");
                        ServerFailed?.Invoke("Audio engine stopped repeatedly. Click Retry Launch or Restart Audio Engine.");
                        break;
                    }
                    _unexpectedRestartCount++;
                    int delayMs = Math.Min(10000, 1000 * (1 << (_unexpectedRestartCount - 1)));
                    AppLogger.Warn($"Audio engine exited unexpectedly; restarting in {delayMs}ms (attempt {_unexpectedRestartCount}/{MaxWatchdogRestarts}).");
                    await Task.Delay(delayMs, token);
                    var res = await EnsureRunningAsync(appDir, msg => AppLogger.Info($"[Watchdog] {msg}"), token);
                    ServerRecovered?.Invoke(res.Port);
                    break; // EnsureRunningAsync starts a fresh watchdog
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    AppLogger.Error("Watchdog restart failed", ex);
                }
                finally
                {
                    _restartGate.Release();
                }
            }
        }, token);
    }

    private void StopWatchdog()
    {
        var old = _watchdogCts;
        _watchdogCts = null;
        if (old != null)
        {
            try { old.Cancel(); } catch { }
            try { old.Dispose(); } catch { }
        }
    }

    public async Task<int> RestartOwnedOrStartNewAsync(
        string appDir,
        Action<string> onStatus,
        CancellationToken ct = default)
    {
        StopWatchdog();
        StopOwnedServer();
        await Task.Delay(250, ct);
        var result = await EnsureRunningAsync(appDir, onStatus, ct);
        return result.Port;
    }

    private void AppendLog(string line)
    {
        _recentLogs.Enqueue(line);
        while (_recentLogs.Count > 35 && _recentLogs.TryDequeue(out _)) { }
    }

    public static async Task<int> FindRunningServerAsync(string appDir, CancellationToken ct = default)
    {
        int hinted = ReadPortHint(appDir);
        if (hinted != 0 && await IsMusicFlowOnAsync(hinted, ct))
        {
            return hinted;
        }

        var ports = Enumerable.Range(FirstPort, LastPort - FirstPort + 1)
            .Where(p => p != hinted)
            .ToArray();

        var tasks = ports.Select(async p => (Port: p, Ok: await IsMusicFlowOnAsync(p, ct))).ToArray();
        var results = await Task.WhenAll(tasks);

        foreach (var r in results)
        {
            if (r.Ok) return r.Port;
        }

        return 0;
    }

    private static int ReadPortHint(string appDir)
    {
        string[] candidates =
        {
            Path.Combine(AppLogger.DataDir, "runtime.json"),
            Path.Combine(appDir, "data", "runtime.json")
        };
        foreach (string file in candidates)
        {
            try
            {
                if (!File.Exists(file)) continue;
                string json = File.ReadAllText(file);
                var match = Regex.Match(json, "\"port\"\\s*:\\s*(\\d+)", RegexOptions.IgnoreCase);
                if (match.Success && int.TryParse(match.Groups[1].Value, out int port))
                {
                    return port;
                }
            }
            catch (Exception ex)
            {
                AppLogger.Warn($"Failed reading runtime hint {file}", ex);
            }
        }
        return 0;
    }

    private static async Task<bool> IsMusicFlowOnAsync(int port, CancellationToken ct)
    {
        try
        {
            using var resp = await HealthClient.GetAsync($"http://127.0.0.1:{port}/api/health", ct);
            if (!resp.IsSuccessStatusCode) return false;
            string body = await resp.Content.ReadAsStringAsync(ct);
            return body.Contains("musicflow", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private async Task RunNpmInstallAsync(string appDir, CancellationToken ct)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = "/c npm install --omit=dev",
            WorkingDirectory = appDir,
            CreateNoWindow = true,
            UseShellExecute = false,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start npm install.");
        _job?.TryAssignProcess(proc);
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromMinutes(5));
        try
        {
            await proc.WaitForExitAsync(timeoutCts.Token);
        }
        catch
        {
            try { if (!proc.HasExited) proc.Kill(entireProcessTree: true); } catch { }
            throw;
        }
        if (proc.ExitCode != 0)
        {
            throw new InvalidOperationException($"npm install failed with exit code {proc.ExitCode}.");
        }
    }

    private static string FindNodeExecutable(string appDir)
    {
        string[] candidates =
        {
            Path.Combine(appDir, "node.exe"),
            Path.Combine(AppContext.BaseDirectory, "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"nodejs\node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"nvm\node.exe")
        };

        foreach (string c in candidates)
        {
            if (File.Exists(c)) return c;
        }

        return "node";
    }

    public void StopOwnedServer()
    {
        StopWatchdog();
        if (!_ownedServer && _serverProcess == null) return;
        _ownedServer = false;

        try
        {
            if (_serverProcess != null && !_serverProcess.HasExited)
            {
                int pid = _serverProcess.Id;
                _serverProcess.Kill(entireProcessTree: true);
                _serverProcess.WaitForExit(1500);
                CleanupRuntimeFileIfOwned(pid);
            }
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Error stopping Node.js server process", ex);
        }
        finally
        {
            _serverProcess?.Dispose();
            _serverProcess = null;
        }
    }

    private void CleanupRuntimeFileIfOwned(int pid)
    {
        string[] candidates =
        {
            Path.Combine(AppLogger.DataDir, "runtime.json"),
            string.IsNullOrEmpty(CurrentAppDir) ? string.Empty : Path.Combine(CurrentAppDir, "data", "runtime.json")
        };
        foreach (string runtimeFile in candidates)
        {
            try
            {
                if (string.IsNullOrEmpty(runtimeFile) || !File.Exists(runtimeFile)) continue;
                string json = File.ReadAllText(runtimeFile);
                if (Regex.IsMatch(json, $"\"pid\"\\s*:\\s*{pid}\\b"))
                {
                    File.Delete(runtimeFile);
                }
            }
            catch (Exception ex)
            {
                AppLogger.Warn($"Failed cleaning runtime file {runtimeFile}", ex);
            }
        }
    }

    public void Dispose()
    {
        StopWatchdog();
        StopOwnedServer();
        _job?.Dispose();
        _job = null;
        _restartGate.Dispose();
    }
}
