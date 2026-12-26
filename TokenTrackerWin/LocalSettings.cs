using System.Text.Json;

namespace TokenTrackerWin;

/// <summary>Only mirror dashboard preferences needed by the local shell.
/// The legacy file is read-only. Never replace a malformed settings file.</summary>
internal sealed class LocalSettings
{
    internal static readonly string[] Keys =
    [
        "tokentracker-theme", "tokentracker-appearance", "tokentracker-locale", "tt.tokenUnitSystem",
        "tt.tokenFormat", "tt.tokenGrouping", "tt.overviewPeriod", "tt:trend-view", "tokentracker-currency",
        "tokentracker-exchange-rates", "tokentracker-exchange-rate-source",
        "tokentracker-exchange-rate-fetched-at"
    ];
    private readonly string _path;
    private readonly Dictionary<string, string> _values = new();
    private bool _writable = true;
    public IReadOnlyDictionary<string, string> Values => _values;
    public string? Get(string key) => _values.GetValueOrDefault(key);
    public event Action? Changed;

    public LocalSettings(string directory)
    {
        _path = Path.Combine(directory, "local-preferences.json");
        try
        {
            if (File.Exists(_path))
            {
                var values = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(_path));
                if (values is null) { _writable = false; return; }
                foreach (var (key, value) in values)
                    if (Allowed(key, value)) _values[key] = value;
                return;
            }

            var legacy = Path.Combine(directory, "native-settings.json");
            if (!File.Exists(legacy)) return;
            using var json = JsonDocument.Parse(File.ReadAllText(legacy));
            foreach (var (oldKey, key) in new[] {
                ("Theme", "tokentracker-theme"), ("Appearance", "tokentracker-appearance"), ("Locale", "tokentracker-locale"),
                ("TokenUnitSystem", "tt.tokenUnitSystem") })
            {
                if (json.RootElement.TryGetProperty(oldKey, out var item)
                    && item.ValueKind == JsonValueKind.String && item.GetString() is { } value
                    && Allowed(key, value)) _values[key] = value;
            }
        }
        catch { _writable = !File.Exists(_path); }
    }

    private static bool Allowed(string key, string? value) => key switch
    {
        "tokentracker-appearance" => value is "classic" or "glass",
        "tt.overviewPeriod" => value is "day" or "week" or "month" or "total",
        "tt:trend-view" => value is "year" or "period",
        _ => Keys.Contains(key) && value is { Length: > 0 and <= 4096 }
    };

    public void Set(string key, string? value)
    {
        if (!Keys.Contains(key) || value == Get(key)) return;
        if (value is null) _values.Remove(key);
        else if (Allowed(key, value)) _values[key] = value;
        else return;
        if (_writable)
        {
            var temporary = _path + "." + Guid.NewGuid().ToString("N");
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
                File.WriteAllText(temporary, JsonSerializer.Serialize(_values));
                File.Move(temporary, _path, overwrite: true);
            }
            catch
            {
                try { File.Delete(temporary); } catch { }
                Diag.Log("preferences", "Cannot save local preferences.");
            }
        }
        Changed?.Invoke();
    }
}
