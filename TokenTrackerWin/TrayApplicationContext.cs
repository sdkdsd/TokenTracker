using Microsoft.Win32;

namespace TokenTrackerWin;

internal sealed class TrayApplicationContext : ApplicationContext
{
    private readonly Control _dispatcher = new();
    private readonly ServerManager _server = new();
    private static readonly string SettingsDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TokenTracker");
    private readonly LocalSettings _settings = new(SettingsDirectory);
    internal WindowBehavior Behavior { get; } = new(SettingsDirectory);
    private readonly ContextMenuStrip _menu = new() { ShowCheckMargin = true, ShowImageMargin = false };
    private readonly TrayMenuRenderer _renderer = new();
    private readonly ToolStripMenuItem _summary = new(), _open = new(), _sync = new(), _startup = new(), _quit = new();
    private readonly NotifyIcon _tray = new();
    private readonly System.Windows.Forms.Timer _syncTimer = new() { Interval = 5 * 60 * 1000 };
    private readonly System.Windows.Forms.Timer _totalsTimer = new() { Interval = 30 * 1000 };
    private readonly CancellationTokenSource _lifetime = new();
    private DashboardWindow? _dashboard;
    private UsagePoller.UsageStats? _stats;
    private bool _syncing, _reading, _readAgain;
    private volatile bool _done;

    public TrayApplicationContext()
    {
        _ = _dispatcher.Handle;
        _menu.Renderer = _renderer;
        _menu.Items.AddRange(new ToolStripItem[] {
            _summary, new ToolStripSeparator(), _open, _sync, _startup, new ToolStripSeparator(), _quit
        });
        _summary.Click += (_, _) => Open();
        _open.Click += (_, _) => Open();
        _sync.Click += (_, _) => _server.TriggerSync();
        _startup.Click += (_, _) => SetStartup(!_startup.Checked);
        _quit.Click += (_, _) => ExitThread();
        _tray.ContextMenuStrip = _menu;
        _tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        _tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) Open(); };
        _menu.Opening += (_, _) => RefreshMenu();
        _settings.Changed += ApplyPreferences;
        SystemEvents.UserPreferenceChanged += SystemChanged;
        _server.StatusChanged += status => Post(() =>
        {
            if (status != _server.Status) return;
            _dashboard?.ServerChanged();
            RefreshMenu();
            if (status != ServerManager.ServerStatus.Running) return;
            ReadSummary();
            _server.TriggerStartupScan();
        });
        _server.SyncStarted += () => Post(() => { _syncing = true; RefreshMenu(); PushSettings(); });
        _server.SyncCompleted += () => Post(() =>
        {
            _syncing = false;
            RefreshMenu();
            PushSettings();
            ReadSummary();
            _dashboard?.SyncCompleted();
        });
        _totalsTimer.Tick += (_, _) => ReadSummary();
        _syncTimer.Tick += (_, _) => _server.TriggerBackgroundSync();
        _totalsTimer.Start();
        _syncTimer.Start();
        RefreshMenu();
        _tray.Visible = true;
        _ = _server.EnsureServerRunningAsync();
    }

    private void Post(Action action)
    {
        if (_done) return;
        try { _dispatcher.BeginInvoke(() => { if (!_done) action(); }); }
        catch (InvalidOperationException) when (_done) { }
    }

    public void RequestActivation() => Post(Open);

    private void Open()
    {
        if (_dashboard is null || _dashboard.IsDisposed)
        {
            _dashboard = new DashboardWindow(_server, _settings, Behavior);
            _dashboard.SettingsRequested += PushSettings;
            _dashboard.StartupChanged += SetStartup;
            _dashboard.QuitRequested += ExitThread;
        }
        _dashboard.ActivateDashboard();
        PushSettings();
    }

    private void SystemChanged(object sender, UserPreferenceChangedEventArgs e) => Post(ApplyPreferences);

    private void ApplyPreferences()
    {
        RefreshMenu();
        _dashboard?.ApplyTheme();
    }

    private void RefreshMenu()
    {
        _renderer.SetPalette(TrayMenuRenderer.PaletteFor(NativeTheme.ResolveIsLight(
            _settings.Get(NativeTheme.PreferenceKey))));
        _menu.BackColor = _renderer.Colors.MenuBackground;
        _menu.ForeColor = _renderer.Colors.Text;
        var strings = TrayStrings.For(NativeLocalization.ResolveLocale(_settings.Get(NativeLocalization.PreferenceKey)));
        var (symbol, rate) = Currency.Read(_settings);
        var chinese = TokenUnits.Normalize(_settings.Get("tt.tokenUnitSystem")) == TokenUnits.Chinese;
        _summary.Text = _stats is null ? strings.NoData
            : $"{strings.Today} {UsagePoller.FormatTokens(_stats.Tokens, chinese)} · {symbol}{_stats.CostUsd * rate:F2}";
        _tray.Text = $"{Constants.AppDisplayName} · {_summary.Text}";
        _open.Text = strings.Open;
        _sync.Text = strings.Sync + (_syncing ? "…" : "");
        _sync.Enabled = !_syncing && _server.Status == ServerManager.ServerStatus.Running;
        _quit.Text = strings.Quit;
        _startup.Text = strings.Launch;
        try { _startup.Checked = LaunchAtStartup.IsEnabled; }
        catch { _startup.Enabled = false; }
    }

    private void SetStartup(bool enabled)
    {
        try
        {
            if (enabled) LaunchAtStartup.Enable();
            else LaunchAtStartup.Disable();
        }
        catch (Exception e) { Diag.Log("startup", e.GetType().Name); }
        RefreshMenu();
        PushSettings();
    }

    private void PushSettings() => _dashboard?.PushSettings(new
    {
        platform = "windows", launchAtLogin = _startup.Checked, launchAtLoginSupported = _startup.Enabled,
        launchSilently = Behavior.StartSilently, launchSilentlySupported = true,
        quitOnClose = Behavior.QuitOnClose, quitOnCloseSupported = true,
        isSyncing = _syncing, version = typeof(Program).Assembly.GetName().Version?.ToString(3)
    });

    private async void ReadSummary()
    {
        if (_done || _server.Status != ServerManager.ServerStatus.Running) return;
        if (_reading) { _readAgain = true; return; }
        _reading = true;
        try
        {
            var origin = _server.BaseUrl;
            var stats = await UsagePoller.ReadAsync(origin, _lifetime.Token);
            if (!_done && stats != null && origin == _server.BaseUrl)
            {
                _stats = stats;
                RefreshMenu();
            }
        }
        catch (Exception e) { if (!_done) Diag.Log("summary", e.GetType().Name); }
        finally
        {
            _reading = false;
            if (_readAgain) { _readAgain = false; Post(ReadSummary); }
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !_done)
        {
            _done = true;
            SystemEvents.UserPreferenceChanged -= SystemChanged;
            _lifetime.Cancel();
            _totalsTimer.Dispose();
            _syncTimer.Dispose();
            _dashboard?.Dispose();
            _server.Dispose();
            _tray.Visible = false;
            _tray.Dispose();
            _menu.Dispose();
            _dispatcher.Dispose();
            _lifetime.Dispose();
        }
        base.Dispose(disposing);
    }
}
