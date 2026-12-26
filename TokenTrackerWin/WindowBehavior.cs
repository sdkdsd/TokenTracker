using System.Text.Json;
using System.Text.Json.Serialization;

namespace TokenTrackerWin;

/// <summary>Local launch and close preferences. Keep them independent of a WebView
/// profile, port, and registry login entry. Only publish a change after it saves.</summary>
internal sealed class WindowBehavior
{
    private sealed record Options(bool StartSilently = false, bool QuitOnClose = false)
    {
        [JsonExtensionData]
        public Dictionary<string, JsonElement>? Additional { get; init; }
    }
    private readonly string _path;
    private Options _values = new();
    private bool _quitPending;
    public bool StartSilently => _values.StartSilently;
    public bool QuitOnClose => _values.QuitOnClose;

    public WindowBehavior(string directory)
    {
        _path = Path.Combine(directory, "window-preferences.json");
        try { _values = Read(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }
    }

    private Options Read()
    {
        try
        {
            return JsonSerializer.Deserialize<Options>(File.ReadAllText(_path)) ?? throw new JsonException();
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return new();
        }
    }

    public bool Set(string? key, bool value)
    {
        if (key is not ("launchSilently" or "quitOnClose")) return false;
        var temporary = _path + "." + Guid.NewGuid().ToString("N");
        try
        {
            var current = Read();
            var next = key == "launchSilently"
                ? current with { StartSilently = value }
                : current with { QuitOnClose = value };
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            File.WriteAllText(temporary, JsonSerializer.Serialize(next));
            File.Move(temporary, _path, overwrite: true);
            _values = next;
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            try { File.Delete(temporary); } catch { }
            Diag.Log("preferences", "Cannot save window preferences.");
            return false;
        }
    }

    // A second manual launch always activates the already-running window.
    public bool OpenOnFirstLaunch(bool launchedAtLogin) => !launchedAtLogin && !StartSilently;

    public void RequestClose(Action hide, Action queueQuit)
    {
        if (_quitPending) return;
        if (!QuitOnClose) { hide(); return; }
        _quitPending = true;
        queueQuit();
    }
}
