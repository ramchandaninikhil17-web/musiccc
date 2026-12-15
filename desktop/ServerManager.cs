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

    public string? CurrentAppDir { get; private set; }
    public int CurrentPort { get; private set; }
    public bool OwnsServer => _ownedServer && _serverProcess != null && !_serverProcess.HasExited;

    public string? ResolveAppDirectory(bool promptIfMissing = true)
    {
        var candidates = new List<string?>
        {
            AppContext.BaseDirectory,
            Environment.CurrentDirectory
        };

        // Walk up a few levels in case launched from desktop/bin/Release/...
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
            catch { }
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
        catch { }
    }

    public async Task<ServerStartResult> EnsureRunningAsync(
        string appDir,
        Action<string> onStatus,
        CancellationToken ct = default)
    {
        CurrentAppDir = appDir;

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
        psi.Environment["MUSICFLOW_LITE_DESKTOP"] = "1";

        Process proc;
        try
        {
            proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start Node.js process.");
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException(
                $"Could not launch Node.js ({nodeExe}).\nMake sure Node.js >= 18 is installed.\n\nDetails: {ex.Message}", ex);
        }

        _serverProcess = proc;
        _ownedServer = true;
        _job.TryAssignProcess(proc);

        proc.OutputDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) AppendLog(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) AppendLog(e.Data); };
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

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
                return new ServerStartResult { Port = port, OwnedByUs = true, AppDir = appDir };
            }

            await Task.Delay(75, ct);
        }

        string timeoutLogs = string.Join(Environment.NewLine, _recentLogs);
        throw new TimeoutException(
            $"MusicFlow server did not respond within {StartupTimeoutMs / 1000}s.\n\n{timeoutLogs}".Trim());
    }

    public async Task<int> RestartOwnedOrStartNewAsync(
        string appDir,
        Action<string> onStatus,
        CancellationToken ct = default)
    {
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
        try
        {
            string file = Path.Combine(appDir, "data", "runtime.json");
            if (!File.Exists(file)) return 0;
            string json = File.ReadAllText(file);
            var match = Regex.Match(json, "\"port\"\\s*:\\s*(\\d+)", RegexOptions.IgnoreCase);
            if (match.Success && int.TryParse(match.Groups[1].Value, out int port))
            {
                return port;
            }
        }
        catch { }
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

    private static async Task RunNpmInstallAsync(string appDir, CancellationToken ct)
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
        using var proc = Process.Start(psi);
        if (proc != null)
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromMinutes(5));
            await proc.WaitForExitAsync(timeoutCts.Token);
        }
    }

    private static string FindNodeExecutable(string appDir)
    {
        string[] candidates =
        {
            Path.Combine(appDir, "node.exe"),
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
        if (!_ownedServer) return;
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
        catch { }
        finally
        {
            _serverProcess?.Dispose();
            _serverProcess = null;
        }
    }

    private void CleanupRuntimeFileIfOwned(int pid)
    {
        try
        {
            if (string.IsNullOrEmpty(CurrentAppDir)) return;
            string runtimeFile = Path.Combine(CurrentAppDir, "data", "runtime.json");
            if (!File.Exists(runtimeFile)) return;
            string json = File.ReadAllText(runtimeFile);
            if (Regex.IsMatch(json, $"\"pid\"\\s*:\\s*{pid}\\b"))
            {
                File.Delete(runtimeFile);
            }
        }
        catch { }
    }

    public void Dispose()
    {
        StopOwnedServer();
        _job?.Dispose();
        _job = null;
    }
}
