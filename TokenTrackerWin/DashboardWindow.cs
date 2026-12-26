using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TokenTrackerWin;

/// <summary>One local dashboard. Release its renderer's CPU while hidden.</summary>
internal sealed class DashboardWindow : Form
{
    private readonly ServerManager _server;
    private readonly LocalSettings _settings;
    private readonly WindowBehavior _behavior;
    private readonly Label _status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
    private readonly Button _retry = new() { Dock = DockStyle.Bottom, Height = 44 };
    private WebView2? _view;
    private WebViewActivity? _activity;
    private bool _starting;
    private string? _origin;

    public event Action? SettingsRequested;
    public event Action<bool>? StartupChanged;
    public event Action? QuitRequested;

    public DashboardWindow(ServerManager server, LocalSettings settings, WindowBehavior behavior)
    {
        _server = server;
        _settings = settings;
        _behavior = behavior;
        Text = Constants.AppDisplayName;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        // Keep standard WinForms maximize and resize rules for the active work area.
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1280, 800);
        MinimumSize = new Size(Math.Min(560, area.Width), Math.Min(400, area.Height));
        Size = new Size(Math.Clamp(area.Width - 60, MinimumSize.Width, 1360),
            Math.Clamp(area.Height - 60, MinimumSize.Height, 900));
        Controls.AddRange([_status, _retry]);
        _retry.Click += (_, _) =>
        {
            if (_server.Status == ServerManager.ServerStatus.Running) StartWebView();
            else _ = _server.EnsureServerRunningAsync();
        };
        VisibleChanged += (_, _) => UpdateActivity();
        Resize += (_, _) => UpdateActivity();
        FormClosing += (_, e) =>
        {
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            _behavior.RequestClose(Hide, () => BeginInvoke(() => QuitRequested?.Invoke()));
        };
        _status.Text = Strings.Loading;
        _retry.Text = Strings.Retry;
        _retry.Visible = false;
    }

    private TrayStrings Strings => TrayStrings.For(NativeLocalization.ResolveLocale(
        _settings.Get(NativeLocalization.PreferenceKey)));
    private void UpdateActivity() => _activity?.Update(Visible && WindowState != FormWindowState.Minimized);

    public void ActivateDashboard()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        ApplyTheme();
        ServerChanged();
    }

    public void ServerChanged()
    {
        if (_server.Status == ServerManager.ServerStatus.Running)
        {
            if (Visible && _origin != _server.BaseUrl) StartWebView();
            return;
        }
        // Never show a page still pointing at a retired loopback server.
        ResetView();
        _retry.Visible = _server.Status == ServerManager.ServerStatus.Failed;
        _status.Text = _server.LastError ?? Strings.Loading;
    }

    public void ApplyTheme()
    {
        var light = NativeTheme.ResolveIsLight(_settings.Get(NativeTheme.PreferenceKey));
        BackColor = light ? Color.FromArgb(245, 245, 245) : Color.FromArgb(10, 10, 10);
        if (_view is not null) _view.DefaultBackgroundColor = BackColor;
        ForeColor = light ? Color.Black : Color.White;
        if (IsHandleCreated)
        {
            var dark = light ? 0 : 1;
            _ = DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        }
        PushAppearance();
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint window, int attribute, ref int value, int bytes);

    private void ResetView()
    {
        _origin = null;
        _activity?.Dispose();
        _activity = null;
        _view?.Dispose();
        _view = null;
        _status.Visible = true;
    }

    private async void StartWebView()
    {
        if (_starting || IsDisposed) return;
        _starting = true;
        ResetView();
        _status.Text = Strings.Loading;
        _retry.Visible = false;
        var origin = _server.BaseUrl;
        var view = _view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
        Controls.Add(view);
        view.SendToBack();
        try
        {
            // Keep the original profile so local dashboard preferences survive migration.
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "TokenTracker", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, folder, null);
            if (_view != view) return;
            await view.EnsureCoreWebView2Async(env);
            if (_view != view) return;
            var core = view.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.NavigationStarting += (_, e) => e.Cancel = !Permits(e.Uri)
                && !e.Uri.StartsWith("blob:" + origin + "/", StringComparison.Ordinal);
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, e) =>
            {
                var url = e.Request.Uri;
                if (!Permits(url) && !url.StartsWith("data:") && !url.StartsWith("blob:"))
                    e.Response = env.CreateWebResourceResponse(null, 403, "Local only", "");
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessExited && !IsDisposed)
                    BeginInvoke(() => { if (_view == view) StartWebView(); });
            };
            core.WebMessageReceived += (_, e) => HandleMessage(core, e);
            core.NavigationCompleted += (_, e) =>
            {
                if (_view != view) return;
                if (!e.IsSuccess)
                {
                    _status.Text = $"WebView2 · {e.WebErrorStatus}";
                    _retry.Visible = true;
                    view.Visible = false;
                    _status.Visible = true;
                    return;
                }
                _status.Visible = false;
                _activity?.Dispose();
                _activity = new WebViewActivity(visible => view.Visible = visible, core.Resume,
                    core.TrySuspendAsync, text => Diag.Log("dashboard", text));
                UpdateActivity();
                SettingsRequested?.Invoke();
                PushAppearance();
            };
            await core.AddScriptToExecuteOnDocumentCreatedAsync(PreferenceScript(origin));
            if (_view != view) return;
            _origin = origin;
            core.Navigate(origin + "/?app=1");
        }
        catch (Exception ex)
        {
            if (_view != view) return;
            ResetView();
            _status.Text = $"Microsoft Edge WebView2 Runtime · {ex.GetType().Name}";
            _retry.Visible = true;
        }
        finally
        {
            _starting = false;
            if (!IsDisposed && _view is null && !_retry.Visible && Visible
                && _server.Status == ServerManager.ServerStatus.Running)
                BeginInvoke(StartWebView);
        }
    }

    private bool Permits(string url) => _origin == _server.BaseUrl
        && _server.Status == ServerManager.ServerStatus.Running
        && LocalUsageExport.PermitsSource(url, url, _server.BaseUrl);

    // WebView localStorage is origin-scoped. Seed missing keys after a port change
    // and listen only for display preferences, never enumerating unrelated storage.
    private string PreferenceScript(string origin)
    {
        using var stream = typeof(DashboardWindow).Assembly.GetManifestResourceStream("LocalPreferences.js")!;
        using var reader = new StreamReader(stream);
        return $"({reader.ReadToEnd()})(" + JsonSerializer.Serialize(origin) + ","
            + JsonSerializer.Serialize(LocalSettings.Keys) + "," + JsonSerializer.Serialize(_settings.Values) + ");";
    }

    private async void HandleMessage(CoreWebView2 core, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (core != _view?.CoreWebView2 || !Permits(core.Source) || !Permits(e.Source)) return;
            using var doc = JsonDocument.Parse(e.TryGetWebMessageAsString());
            var m = doc.RootElement;
            switch (m.GetProperty("type").GetString())
            {
                case "getSettings": SettingsRequested?.Invoke(); break;
                case "getSystemAppearance": PushAppearance(); break;
                case "preference":
                    _settings.Set(m.GetProperty("key").GetString() ?? "", m.GetProperty("value").GetString());
                    break;
                case "setSetting":
                    var key = m.GetProperty("key").GetString();
                    if (key == "launchAtLogin") StartupChanged?.Invoke(m.GetProperty("value").GetBoolean());
                    if (key is "launchSilently" or "quitOnClose")
                    {
                        _behavior.Set(key, m.GetProperty("value").GetBoolean());
                        SettingsRequested?.Invoke();
                    }
                    if (key == TokenUnits.SettingKey)
                        _settings.Set("tt.tokenUnitSystem", TokenUnits.Normalize(m.GetProperty("value").GetString()));
                    break;
                case "action":
                    var action = m.GetProperty("name").GetString();
                    if (action == "syncNow") _server.TriggerSync();
                    if (action == "quit") BeginInvoke(() => QuitRequested?.Invoke());
                    break;
                case "saveLocalUsageExport":
                    var result = await Task.Run(() =>
                    {
                        try { return LocalUsageExport.Save(m, LocalUsageExport.GetDownloadsDirectory()); }
                        catch { return new LocalUsageExportResult(m.GetProperty("requestId").GetString() ?? "",
                            false, ErrorCode: "save_failed"); }
                    });
                    if (core == _view?.CoreWebView2) Dispatch("tokentracker:local-export-result", result);
                    break;
            }
        }
        catch (Exception ex) { Diag.Log("bridge", ex.GetType().Name); }
    }

    private void PushAppearance() => Dispatch("native:systemAppearanceChanged",
        new { isDark = !NativeTheme.ResolveIsLight(NativeTheme.SystemPreference) });
    public void SyncCompleted() => Dispatch("native:syncCompleted", new { });
    public void PushSettings(object detail) => Dispatch("native:settings", detail);

    private async void Dispatch(string name, object detail)
    {
        try
        {
            if (_view?.CoreWebView2 is not { } core || !Permits(core.Source) || !Visible) return;
            await core.ExecuteScriptAsync("window.dispatchEvent(new CustomEvent('" + name
                + "',{ detail:" + JsonSerializer.Serialize(detail) + " }));");
        }
        catch (Exception ex) { Diag.Log("bridge", ex.GetType().Name); }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _activity?.Dispose();
        base.Dispose(disposing);
    }
}
