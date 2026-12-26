using System.Text.Json;

namespace TokenTrackerWin;

internal static class Currency
{
    private static readonly Dictionary<string, (string Symbol, decimal DefaultRate)> Map =
        new(StringComparer.OrdinalIgnoreCase)
        {
            ["USD"] = ("$", 1m),
            ["EUR"] = ("€", 0.92m),
            ["GBP"] = ("£", 0.79m),
            ["CNY"] = ("¥", 7.2m),
            ["JPY"] = ("¥", 155m),
            ["HKD"] = ("HK$", 7.8m),
        };

    public static (string Symbol, decimal Rate) Read(LocalSettings settings)
    {
        var code = settings.Get("tokentracker-currency")?.ToUpperInvariant() ?? "USD";
        if (!Map.TryGetValue(code, out var defaults) || code == "USD") return Map["USD"];
        if (settings.Get("tokentracker-exchange-rates") is not { } rates) return defaults;
        try
        {
            using var json = JsonDocument.Parse(rates);
            if (json.RootElement.TryGetProperty(code, out var value)
                && value.TryGetDecimal(out var rate) && rate > 0) return (defaults.Symbol, rate);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException) { }
        return defaults;
    }
}
