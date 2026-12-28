using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace MusicFlowLite;

internal sealed class MainForm : Form
{
    private static readonly Color OledBlack = Color.FromArgb(11, 10, 8);
    private static readonly Color SurfaceDark = Color.FromArgb(22, 20, 15);
    private static readonly Color CreamInk = Color.FromArgb(243, 235, 216);
    private static readonly Color MutedCream = Color.FromArgb(184, 174, 155);
    private static readonly Color BottleGreen = Color.FromArgb(31, 61, 43);
    private static readonly Color AccentBrass = Color.FromArgb(184, 137, 45);

    private static readonly string StateDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MusicFlowLite");
    private static readonly string WindowStateFile = Path.Combine(StateDir, "window.json");
    private static readonly string WebViewUserDataDir = Path.Combine(StateDir, "WebView2");

    private readonly ServerManager _serverManager = new();
    private readonly CancellationTokenSource _lifetimeCts = new();
    private readonly WebView2 _webView;
    private readonly Panel _splashPanel;
    private readonly Label _statusLabel;
    private readonly Button _retryButton;
    private NotifyIcon? _trayIcon;
    private readonly EventWaitHandle _bringToFrontEvent;

    private string? _appDir;
    private int _activePort;
    private int _rendererCrashCount;
    private bool _webViewReady;
    private bool _allowClose = true;
    private bool _isFullScreen;
    private readonly List<int> _registeredHotkeys = new();
    private FormBorderStyle _preFullScreenBorder = FormBorderStyle.Sizable;
    private FormWindowState _preFullScreenState = FormWindowState.Normal;
    private Rectangle _preFullScreenBounds;

    private const int WM_HOTKEY = 0x0312;
    private const uint MOD_NOREPEAT = 0x4000;
    private const int HOTKEY_PLAY_PAUSE = 1001;
    private const int HOTKEY_NEXT = 1002;
    private const int HOTKEY_PREV = 1003;
    private const int HOTKEY_STOP = 1004;
    private const uint VK_MEDIA_NEXT_TRACK = 0xB0;
    private const uint VK_MEDIA_PREV_TRACK = 0xB1;
    private const uint VK_MEDIA_STOP = 0xB2;
    private const uint VK_MEDIA_PLAY_PAUSE = 0xB3;

    public MainForm(EventWaitHandle bringToFrontEvent)
    {
        _bringToFrontEvent = bringToFrontEvent;

        Text = "MusicFlow";
        BackColor = OledBlack;
        ForeColor = Color.White;
        MinimumSize = new Size(420, 620);
        StartPosition = FormStartPosition.Manual;

        try
        {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Failed loading executable icon", ex);
        }

        RestoreWindowBounds();

        // Embedded hardware-accelerated WebView2 control
        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = OledBlack,
            Visible = true
        };

        // Sleek dark splash overlay shown immediately on launch (zero white flash)
        _splashPanel = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = OledBlack
        };

        var centerBox = new Panel
        {
            Size = new Size(380, 220),
            BackColor = OledBlack
        };

        var titleLabel = new Label
        {
            Text = "MusicFlow",
            Font = new Font("Georgia", 26f, FontStyle.Bold | FontStyle.Italic),
            ForeColor = CreamInk,
            AutoSize = false,
            TextAlign = ContentAlignment.MiddleCenter,
            Dock = DockStyle.Top,
            Height = 56
        };

        var badgeLabel = new Label
        {
            Text = "WINDOWS DESKTOP EDITION",
            Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
            ForeColor = AccentBrass,
            AutoSize = false,
            TextAlign = ContentAlignment.MiddleCenter,
            Dock = DockStyle.Top,
            Height = 24
        };

        _statusLabel = new Label
        {
            Text = "Starting MusicFlow...",
            Font = new Font("Segoe UI", 10f, FontStyle.Regular),
            ForeColor = MutedCream,
            AutoSize = false,
            TextAlign = ContentAlignment.MiddleCenter,
            Dock = DockStyle.Top,
            Height = 48
        };

        _retryButton = new Button
        {
            Text = "Retry Launch",
            FlatStyle = FlatStyle.Flat,
            BackColor = BottleGreen,
            ForeColor = CreamInk,
            Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
            Size = new Size(148, 40),
            Visible = false,
            Cursor = Cursors.Hand
        };
        _retryButton.FlatAppearance.BorderColor = CreamInk;
        _retryButton.FlatAppearance.BorderSize = 2;
        _retryButton.Location = new Point((centerBox.Width - _retryButton.Width) / 2, 145);
        _retryButton.Click += async (_, _) => await StartAppAsync();

        centerBox.Controls.Add(_retryButton);
        centerBox.Controls.Add(_statusLabel);
        centerBox.Controls.Add(badgeLabel);
        centerBox.Controls.Add(titleLabel);

        _splashPanel.Controls.Add(centerBox);
        _splashPanel.Resize += (_, _) =>
        {
            centerBox.Location = new Point(
                Math.Max(0, (_splashPanel.ClientSize.Width - centerBox.Width) / 2),
                Math.Max(0, (_splashPanel.ClientSize.Height - centerBox.Height) / 2));
        };

        Controls.Add(_webView);
        Controls.Add(_splashPanel);
        _splashPanel.BringToFront();

        Shown += async (_, _) =>
        {
            InitializeTrayIcon();
            HookSystemEvents();
            await StartAppAsync();
        };
        FormClosing += OnFormClosing;
        StartBringToFrontListener();
    }

    private bool _systemEventsHooked;

    private void HookSystemEvents()
    {
        if (_systemEventsHooked) return;
        _systemEventsHooked = true;
        _serverManager.ServerRecovered += OnServerRecovered;
        _serverManager.ServerFailed += OnServerFailed;
        SystemEvents.PowerModeChanged += OnPowerModeChanged;
        NetworkChange.NetworkAvailabilityChanged += OnNetworkAvailabilityChanged;
        NetworkChange.NetworkAddressChanged += OnNetworkAddressChanged;
    }

    private void UnhookSystemEvents()
    {
        if (!_systemEventsHooked) return;
        _systemEventsHooked = false;
        _serverManager.ServerRecovered -= OnServerRecovered;
        _serverManager.ServerFailed -= OnServerFailed;
        SystemEvents.PowerModeChanged -= OnPowerModeChanged;
        NetworkChange.NetworkAvailabilityChanged -= OnNetworkAvailabilityChanged;
        NetworkChange.NetworkAddressChanged -= OnNetworkAddressChanged;
    }

    private void OnServerRecovered(int port)
    {
        if (IsDisposed || !IsHandleCreated) return;
        BeginInvoke(() =>
        {
            int previousPort = _activePort;
            _activePort = port;
            if (previousPort != port && _webViewReady && _webView.CoreWebView2 != null)
            {
                _webView.CoreWebView2.Navigate($"http://localhost:{port}/?autoplay=1");
            }
            else
            {
                RunPlayerScript("if(window.PlaybackController){window.PlaybackController.onServerRecovered();}");
            }
            AppLogger.Info($"Recovered audio engine on port {port}");
        });
    }

    private void OnServerFailed(string message)
    {
        if (IsDisposed || !IsHandleCreated) return;
        BeginInvoke(() => SetError(message));
    }

    private void OnPowerModeChanged(object? sender, PowerModeChangedEventArgs e)
    {
        if (e.Mode == PowerModes.Resume && !IsDisposed && IsHandleCreated)
        {
            BeginInvoke(() => RunPlayerScript("if(window.PlaybackController){window.PlaybackController.onPowerResume();}"));
        }
    }

    private void OnNetworkAvailabilityChanged(object? sender, NetworkAvailabilityEventArgs e)
    {
        if (IsDisposed || !IsHandleCreated) return;
        string flag = e.IsAvailable ? "true" : "false";
        BeginInvoke(() => RunPlayerScript($"if(window.PlaybackController){{window.PlaybackController.onNetworkChange({flag});}}"));
    }

    private void OnNetworkAddressChanged(object? sender, EventArgs e)
    {
        if (IsDisposed || !IsHandleCreated) return;
        bool online = NetworkInterface.GetIsNetworkAvailable();
        string flag = online ? "true" : "false";
        BeginInvoke(() => RunPlayerScript($"if(window.PlaybackController){{window.PlaybackController.onNetworkChange({flag});}}"));
    }

    private void InitializeTrayIcon()
    {
        if (_trayIcon != null) return;
        var trayMenu = new ContextMenuStrip();
        trayMenu.Items.Add("Show MusicFlow", null, (_, _) => RestoreAndFocus());
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Play / Pause", null, (_, _) => RunPlayerScript("document.getElementById('playPauseBtn')?.click();"));
        trayMenu.Items.Add("Next Track", null, (_, _) => RunPlayerScript("document.getElementById('nextBtn')?.click();"));
        trayMenu.Items.Add("Previous Track", null, (_, _) => RunPlayerScript("document.getElementById('prevBtn')?.click();"));
        trayMenu.Items.Add("Mute / Unmute", null, (_, _) => RunPlayerScript("document.getElementById('muteBtn')?.click();"));
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Minimize to Tray", null, (_, _) => HideToTray());

        var minToTrayOnCloseItem = new ToolStripMenuItem("Minimize to Tray on Close")
        {
            Checked = !_allowClose,
            CheckOnClick = true
        };
        minToTrayOnCloseItem.CheckedChanged += (_, _) =>
        {
            _allowClose = !minToTrayOnCloseItem.Checked;
            SaveWindowBounds();
        };
        trayMenu.Items.Add(minToTrayOnCloseItem);

        var lanToggleItem = new ToolStripMenuItem("Allow phones on my Wi-Fi")
        {
            Checked = _serverManager.AllowLanAccess,
            CheckOnClick = true
        };
        lanToggleItem.CheckedChanged += async (_, _) =>
        {
            _serverManager.AllowLanAccess = lanToggleItem.Checked;
            SaveWindowBounds();
            if (lanToggleItem.Checked)
            {
                MessageBox.Show(
                    "MusicFlow will restart on 0.0.0.0 so devices on your local Wi-Fi can connect. Windows Firewall may ask for permission.",
                    "Wi-Fi Access Enabled",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
            }
            await RestartEngineAsync();
        };
        trayMenu.Items.Add(lanToggleItem);

        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Reload Player", null, (_, _) => _webView.CoreWebView2?.Reload());
        trayMenu.Items.Add("Open in Default Browser", null, (_, _) => OpenInDefaultBrowser());
        trayMenu.Items.Add("Restart Audio Engine", null, async (_, _) => await RestartEngineAsync());
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Exit MusicFlow", null, (_, _) => ExitCompletely());

        _trayIcon = new NotifyIcon
        {
            Icon = Icon ?? SystemIcons.Application,
            Text = "MusicFlow Lite",
            ContextMenuStrip = trayMenu,
            Visible = true
        };
        _trayIcon.DoubleClick += (_, _) => RestoreAndFocus();
        _trayIcon.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left) RestoreAndFocus();
        };
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        EnableDarkTitleBar(Handle);
        RegisterGlobalMediaKeys();
    }

    private void RegisterGlobalMediaKeys()
    {
        UnregisterGlobalMediaKeys();
        TryRegisterHotkey(HOTKEY_PLAY_PAUSE, VK_MEDIA_PLAY_PAUSE, "Play/Pause");
        TryRegisterHotkey(HOTKEY_NEXT, VK_MEDIA_NEXT_TRACK, "Next Track");
        TryRegisterHotkey(HOTKEY_PREV, VK_MEDIA_PREV_TRACK, "Previous Track");
        TryRegisterHotkey(HOTKEY_STOP, VK_MEDIA_STOP, "Stop");
    }

    private void TryRegisterHotkey(int id, uint vk, string label)
    {
        try
        {
            if (RegisterHotKey(Handle, id, MOD_NOREPEAT, vk))
            {
                _registeredHotkeys.Add(id);
            }
            else
            {
                AppLogger.Info($"Global media hotkey '{label}' already claimed by another app; skipping.");
            }
        }
        catch (Exception ex)
        {
            AppLogger.Warn($"RegisterHotKey failed for {label}", ex);
        }
    }

    private void UnregisterGlobalMediaKeys()
    {
        if (!IsHandleCreated) return;
        foreach (int id in _registeredHotkeys)
        {
            try { UnregisterHotKey(Handle, id); } catch { }
        }
        _registeredHotkeys.Clear();
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_HOTKEY)
        {
            int id = m.WParam.ToInt32();
            switch (id)
            {
                case HOTKEY_PLAY_PAUSE:
                    RunPlayerScript("document.getElementById('playPauseBtn')?.click();");
                    return;
                case HOTKEY_NEXT:
                    RunPlayerScript("document.getElementById('nextBtn')?.click();");
                    return;
                case HOTKEY_PREV:
                    RunPlayerScript("document.getElementById('prevBtn')?.click();");
                    return;
                case HOTKEY_STOP:
                    RunPlayerScript("if(window.PlaybackController){window.PlaybackController.stop();}else if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused)audioPlayer.pause();");
                    return;
            }
        }
        base.WndProc(ref m);
    }

    private void StartBringToFrontListener()
    {
        var thread = new Thread(() =>
        {
            while (!_lifetimeCts.IsCancellationRequested)
            {
                try
                {
                    if (_bringToFrontEvent.WaitOne(500))
                    {
                        if (!IsDisposed && IsHandleCreated)
                        {
                            BeginInvoke(RestoreAndFocus);
                        }
                    }
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    AppLogger.Warn("BringToFrontListener exception", ex);
                }
            }
        })
        {
            IsBackground = true,
            Name = "BringToFrontListener"
        };
        thread.Start();
    }

    private async Task StartAppAsync()
    {
        _retryButton.Visible = false;
        SetStatus("Locating MusicFlow engine...");

        _appDir = _serverManager.ResolveAppDirectory(promptIfMissing: true);
        if (string.IsNullOrEmpty(_appDir))
        {
            SetError("Could not find server.js. Place MusicFlow.exe in the MusicFlow folder.");
            return;
        }

        try
        {
            bool hasWebView2 = false;
            try
            {
                string? ver = CoreWebView2Environment.GetAvailableBrowserVersionString();
                hasWebView2 = !string.IsNullOrEmpty(ver);
            }
            catch (Exception ex)
            {
                AppLogger.Warn("WebView2 runtime check failed", ex);
            }

            if (!hasWebView2)
            {
                var res = await _serverManager.EnsureRunningAsync(_appDir, SetStatus, _lifetimeCts.Token);
                _activePort = res.Port;
                OpenInDefaultBrowser();
                _allowClose = false;
                HideToTray();
                _trayIcon?.ShowBalloonTip(5000, "MusicFlow Running in Browser", "WebView2 Runtime was not found; MusicFlow opened in your default browser and remains hosted in the tray.", ToolTipIcon.Info);
                return;
            }

            // Boot Node.js backend and initialize WebView2 in parallel for ultra-fast launch
            var webViewTask = EnsureWebViewInitializedAsync();
            var serverTask = _serverManager.EnsureRunningAsync(_appDir, SetStatus, _lifetimeCts.Token);

            await Task.WhenAll(webViewTask, serverTask);

            var serverResult = await serverTask;
            _activePort = serverResult.Port;

            if (_webViewReady && _webView.CoreWebView2 != null)
            {
                SetStatus("Opening MusicFlow...");
                _webView.CoreWebView2.Navigate($"http://localhost:{_activePort}/?autoplay=1");
            }
        }
        catch (WebView2RuntimeNotFoundException ex)
        {
            AppLogger.Warn("WebView2RuntimeNotFoundException fallback", ex);
            if (_activePort == 0 && _appDir != null)
            {
                try
                {
                    var res = await _serverManager.EnsureRunningAsync(_appDir, SetStatus, _lifetimeCts.Token);
                    _activePort = res.Port;
                }
                catch (Exception startEx)
                {
                    AppLogger.Error("Fallback server start failed", startEx);
                }
            }

            if (_activePort != 0)
            {
                OpenInDefaultBrowser();
                _allowClose = false;
                HideToTray();
            }
            else
            {
                SetError("Microsoft Edge WebView2 Runtime is not installed on this PC.");
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            SetError(ex.Message);
        }
    }

    private async Task EnsureWebViewInitializedAsync()
    {
        if (_webViewReady && _webView.CoreWebView2 != null) return;

        Directory.CreateDirectory(WebViewUserDataDir);

        // Lite performance + full localhost feature parity flags:
        // - autoplay without gesture (instant resume)
        // - no background timer throttling (zero audio stutter when minimized)
        // - single lightweight renderer + disabled Edge bloat (sync, translate, extensions, hints)
        const string browserArgs =
            "--autoplay-policy=no-user-gesture-required " +
            "--disable-background-timer-throttling " +
            "--disable-renderer-backgrounding " +
            "--disable-backgrounding-occluded-windows " +
            "--disable-features=Translate,msEdgeAccountConsistency,msEdgeAutofillServerCommunication,msImplicitSignin,OptimizationHints,MediaRouter,CalculateNativeWinOcclusion,BackForwardCache,msSmartScreenProtection,msWebOOUI " +
            "--disable-extensions " +
            "--disable-sync " +
            "--disable-background-networking " +
            "--disable-component-update " +
            "--disable-default-apps " +
            "--disable-domain-reliability " +
            "--disable-client-side-phishing-detection " +
            "--disable-site-isolation-trials " +
            "--renderer-process-limit=1 " +
            "--js-flags=--max-old-space-size=256";

        var envOptions = new CoreWebView2EnvironmentOptions(browserArgs);
        var env = await CoreWebView2Environment.CreateAsync(null, WebViewUserDataDir, envOptions);
        await _webView.EnsureCoreWebView2Async(env);

        var core = _webView.CoreWebView2 ?? throw new InvalidOperationException("WebView2 failed to initialize.");
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = true;
        core.Settings.AreDefaultContextMenusEnabled = true;
#if DEBUG
        core.Settings.AreDevToolsEnabled = true;
#else
        core.Settings.AreDevToolsEnabled = false;
#endif
        core.Profile.PreferredColorScheme = CoreWebView2PreferredColorScheme.Dark;

        // Auto-grant Microphone (for "Hey Ruby" voice assistant), Clipboard, Notifications on localhost
        core.PermissionRequested += (_, args) =>
        {
            if (IsLocalhostUri(args.Uri) && (
                args.PermissionKind == CoreWebView2PermissionKind.Microphone ||
                args.PermissionKind == CoreWebView2PermissionKind.ClipboardRead ||
                args.PermissionKind == CoreWebView2PermissionKind.Notifications))
            {
                args.State = CoreWebView2PermissionState.Allow;
                args.Handled = true;
            }
        };

        core.NavigationStarting += (_, args) =>
        {
            if (IsLocalhostUri(args.Uri)) return;
            if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var extUri) &&
                (extUri.Scheme == Uri.UriSchemeHttp || extUri.Scheme == Uri.UriSchemeHttps))
            {
                args.Cancel = true;
                try
                {
                    Process.Start(new ProcessStartInfo(extUri.AbsoluteUri) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    AppLogger.Warn("Failed opening external link", ex);
                }
            }
            else if (!string.Equals(args.Uri, "about:blank", StringComparison.OrdinalIgnoreCase))
            {
                args.Cancel = true;
            }
        };

        // Route external links to default browser; keep localhost inside the app
        core.NewWindowRequested += (_, args) =>
        {
            if (IsLocalhostUri(args.Uri))
            {
                args.Handled = true;
                core.Navigate(args.Uri);
                return;
            }

            if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
            {
                args.Handled = true;
                try
                {
                    Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    AppLogger.Warn("Failed opening external popup link", ex);
                }
            }
        };

        // HTML5 Fullscreen video / fullscreen player support
        core.ContainsFullScreenElementChanged += (_, _) =>
        {
            BeginInvoke(() => SetFullScreen(core.ContainsFullScreenElement));
        };

        // Hide splash screen as soon as MusicFlow finishes initial navigation
        core.NavigationCompleted += (_, args) =>
        {
            if (IsLocalhostUri(core.Source))
            {
                if (args.IsSuccess)
                {
                    _rendererCrashCount = 0;
                    _splashPanel.Visible = false;
                    _webView.Focus();
                    TrimProcessMemory();
                }
                else
                {
                    SetError($"Could not load MusicFlow (Error: {args.WebErrorStatus}).");
                }
            }
        };

        core.DocumentTitleChanged += (_, _) =>
        {
            string title = core.DocumentTitle;
            if (!string.IsNullOrWhiteSpace(title))
            {
                string display = title.Contains("MusicFlow", StringComparison.OrdinalIgnoreCase)
                    ? title
                    : $"{title} — MusicFlow";
                Text = display;
                if (_trayIcon != null)
                {
                    _trayIcon.Text = display.Length > 63 ? display[..60] + "..." : display;
                }
            }
        };

        // Recover gracefully if a renderer or browser process crashes
        core.ProcessFailed += (_, args) =>
        {
            AppLogger.Warn($"WebView2 ProcessFailed: {args.ProcessFailedKind}");
            if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited ||
                args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
            {
                if (_rendererCrashCount++ < 3)
                {
                    BeginInvoke(() =>
                    {
                        if (_activePort != 0)
                        {
                            _webView.CoreWebView2?.Navigate($"http://localhost:{_activePort}/");
                        }
                    });
                }
                else
                {
                    SetError("The audio UI crashed repeatedly. Click Retry Launch to recover.");
                }
            }
            else if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            {
                _webViewReady = false;
                BeginInvoke(async () => await StartAppAsync());
            }
        };

        _webViewReady = true;
    }

    private bool IsLocalhostUri(string? rawUri)
    {
        if (string.IsNullOrEmpty(rawUri)) return false;
        if (!Uri.TryCreate(rawUri, UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)) return false;
        bool isLoopback = uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
            || uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase);
        return isLoopback && (_activePort == 0 || uri.Port == _activePort);
    }

    private void SetFullScreen(bool enable)
    {
        if (_isFullScreen == enable) return;
        _isFullScreen = enable;

        if (enable)
        {
            _preFullScreenBorder = FormBorderStyle;
            _preFullScreenState = WindowState;
            _preFullScreenBounds = Bounds;

            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            Bounds = Screen.FromHandle(Handle).Bounds;
        }
        else
        {
            FormBorderStyle = _preFullScreenBorder;
            WindowState = _preFullScreenState;
            if (_preFullScreenState == FormWindowState.Normal)
            {
                Bounds = _preFullScreenBounds;
            }
        }
    }

    private void SetStatus(string text)
    {
        if (InvokeRequired)
        {
            BeginInvoke(() => SetStatus(text));
            return;
        }
        _statusLabel.ForeColor = MutedCream;
        _statusLabel.Text = text;
    }

    private void RunPlayerScript(string js)
    {
        try
        {
            if (_webViewReady && _webView.CoreWebView2 != null)
            {
                _ = _webView.CoreWebView2.ExecuteScriptAsync(js);
            }
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Tray player command failed", ex);
        }
    }

    private void SetError(string message)
    {
        if (InvokeRequired)
        {
            BeginInvoke(() => SetError(message));
            return;
        }
        _splashPanel.Visible = true;
        _splashPanel.BringToFront();
        _statusLabel.ForeColor = Color.FromArgb(255, 110, 120);
        _statusLabel.Text = message.Length > 180 ? message[..180] + "..." : message;
        _retryButton.Visible = true;
    }

    public void RestoreAndFocus()
    {
        if (InvokeRequired)
        {
            BeginInvoke(RestoreAndFocus);
            return;
        }

        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }
        Activate();
        BringToFront();
    }

    private void HideToTray()
    {
        Hide();
    }

    private void OpenInDefaultBrowser()
    {
        int port = _activePort != 0 ? _activePort : 3000;
        try
        {
            Process.Start(new ProcessStartInfo($"http://localhost:{port}/") { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            AppLogger.Warn("Failed launching default browser", ex);
        }
    }

    private async Task RestartEngineAsync()
    {
        if (string.IsNullOrEmpty(_appDir)) return;
        _splashPanel.Visible = true;
        _splashPanel.BringToFront();
        _retryButton.Visible = false;
        SetStatus("Restarting MusicFlow engine...");

        try
        {
            _activePort = await _serverManager.RestartOwnedOrStartNewAsync(_appDir, SetStatus, _lifetimeCts.Token);
            if (_webViewReady && _webView.CoreWebView2 != null)
            {
                _webView.CoreWebView2.Navigate($"http://localhost:{_activePort}/?autoplay=1");
            }
        }
        catch (Exception ex)
        {
            SetError(ex.Message);
        }
    }

    private void ExitCompletely()
    {
        _allowClose = true;
        Close();
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (!_allowClose && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            return;
        }

        SaveWindowBounds();
        UnhookSystemEvents();
        UnregisterGlobalMediaKeys();
        _lifetimeCts.Cancel();
        if (_trayIcon != null)
        {
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
        }
        _serverManager.Dispose();
        try { _webView.Dispose(); } catch (Exception ex) { AppLogger.Warn("WebView dispose notice", ex); }
    }

    private sealed class WindowBoundsState
    {
        public int X { get; set; }
        public int Y { get; set; }
        public int Width { get; set; }
        public int Height { get; set; }
        public bool Maximized { get; set; }
        public bool MinimizeToTrayOnClose { get; set; }
        public bool AllowLanAccess { get; set; }
    }

    private void RestoreWindowBounds()
    {
        const int defaultW = 1280;
        const int defaultH = 820;

        try
        {
            if (File.Exists(WindowStateFile))
            {
                var state = JsonSerializer.Deserialize<WindowBoundsState>(File.ReadAllText(WindowStateFile));
                if (state != null)
                {
                    _allowClose = !state.MinimizeToTrayOnClose;
                    _serverManager.AllowLanAccess = state.AllowLanAccess;
                }
                if (state != null && state.Width >= 420 && state.Height >= 600)
                {
                    var rect = new Rectangle(state.X, state.Y, state.Width, state.Height);
                    var screen = Screen.FromRectangle(rect).WorkingArea;
                    if (screen.IntersectsWith(rect))
                    {
                        Location = new Point(
                            Math.Max(screen.Left, Math.Min(state.X, screen.Right - 200)),
                            Math.Max(screen.Top, Math.Min(state.Y, screen.Bottom - 200)));
                        Size = new Size(
                            Math.Min(state.Width, screen.Width),
                            Math.Min(state.Height, screen.Height));
                        if (state.Maximized) WindowState = FormWindowState.Maximized;
                        return;
                    }
                }
            }
        }
        catch (Exception ex) { AppLogger.Warn("RestoreWindowBounds failed", ex); }

        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1440, 900);
        int w = Math.Min(defaultW, area.Width);
        int h = Math.Min(defaultH, area.Height);
        Size = new Size(w, h);
        Location = new Point(area.Left + (area.Width - w) / 2, area.Top + (area.Height - h) / 2);
    }

    private void SaveWindowBounds()
    {
        try
        {
            Rectangle bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            if (bounds.Width < 420 || bounds.Height < 600) return;

            var state = new WindowBoundsState
            {
                X = bounds.X,
                Y = bounds.Y,
                Width = bounds.Width,
                Height = bounds.Height,
                Maximized = WindowState == FormWindowState.Maximized,
                MinimizeToTrayOnClose = !_allowClose,
                AllowLanAccess = _serverManager.AllowLanAccess
            };

            Directory.CreateDirectory(StateDir);
            File.WriteAllText(WindowStateFile, JsonSerializer.Serialize(state));
        }
        catch (Exception ex) { AppLogger.Warn("SaveWindowBounds failed", ex); }
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("kernel32.dll")]
    private static extern bool SetProcessWorkingSetSize(IntPtr proc, IntPtr min, IntPtr max);

    private static void TrimProcessMemory()
    {
        try
        {
            SetProcessWorkingSetSize(Process.GetCurrentProcess().Handle, (IntPtr)(-1), (IntPtr)(-1));
        }
        catch (Exception ex) { AppLogger.Warn("TrimProcessMemory failed", ex); }
    }

    private static void EnableDarkTitleBar(IntPtr hwnd)
    {
        try
        {
            int useDark = 1;
            // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (Win11 / Win10 20H1+), 19 on older Win10
            if (DwmSetWindowAttribute(hwnd, 20, ref useDark, sizeof(int)) != 0)
            {
                DwmSetWindowAttribute(hwnd, 19, ref useDark, sizeof(int));
            }
        }
        catch (Exception ex) { AppLogger.Warn("EnableDarkTitleBar failed", ex); }
    }
}
