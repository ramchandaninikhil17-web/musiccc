using System.Windows.Forms;

namespace MusicFlowLite;

internal static class Program
{
    private const string MutexName = @"Local\MusicFlowLiteDesktop";
    private const string BringToFrontEventName = @"Local\MusicFlowLiteBringToFront";

    [STAThread]
    static void Main()
    {
        using var instanceMutex = new Mutex(true, MutexName, out bool isFirstInstance);
        using var bringToFrontEvent = new EventWaitHandle(false, EventResetMode.AutoReset, BringToFrontEventName);

        if (!isFirstInstance)
        {
            // Bring the existing MusicFlow window to the front instead of silently ignoring
            try { bringToFrontEvent.Set(); } catch (Exception ex) { AppLogger.Warn("Failed signaling bring-to-front", ex); }
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(bringToFrontEvent));
    }
}
