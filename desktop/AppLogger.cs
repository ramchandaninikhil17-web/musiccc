using System.Text;

namespace MusicFlowLite;

internal static class AppLogger
{
    private const long MaxLogBytes = 512 * 1024;
    private const int MaxLogFiles = 5;
    private static readonly object Gate = new();

    public static string DataDir { get; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MusicFlow");

    public static string LogDir { get; } = Path.Combine(DataDir, "logs");
    public static string LogFile { get; } = Path.Combine(LogDir, "app.log");

    public static void Info(string message) => Write("INFO", message);
    public static void Warn(string message, Exception? ex = null) =>
        Write("WARN", ex == null ? message : $"{message}: {ex.GetType().Name}: {ex.Message}");
    public static void Error(string message, Exception? ex = null) =>
        Write("ERROR", ex == null ? message : $"{message}: {ex}");

    private static void Write(string level, string message)
    {
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(LogDir);
                RotateIfNeeded();
                string line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} [{level}] {message}{Environment.NewLine}";
                File.AppendAllText(LogFile, line, Encoding.UTF8);
            }
        }
        catch
        {
            // Logging must never crash the desktop wrapper.
        }
    }

    private static void RotateIfNeeded()
    {
        if (!File.Exists(LogFile)) return;
        var info = new FileInfo(LogFile);
        if (info.Length < MaxLogBytes) return;

        for (int i = MaxLogFiles - 1; i >= 1; i--)
        {
            string src = i == 1 ? LogFile : Path.Combine(LogDir, $"app.{i - 1}.log");
            string dst = Path.Combine(LogDir, $"app.{i}.log");
            if (File.Exists(dst)) File.Delete(dst);
            if (File.Exists(src)) File.Move(src, dst);
        }
    }
}
