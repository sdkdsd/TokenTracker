using System.Globalization;
using System.Text.Json;

namespace TokenTrackerWin;

internal static class UsagePoller
{
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        UseProxy = false,
        AllowAutoRedirect = false
    }) { Timeout = TimeSpan.FromSeconds(10) };

    public sealed record UsageStats(long Tokens, decimal CostUsd);

    public static async Task<UsageStats?> ReadAsync(string baseUrl, CancellationToken token)
    {
        var today = DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var url = $"{baseUrl}/functions/tokentracker-usage-summary?from={today}&to={today}{TimeZoneQuery()}";
        using var response = await Http.GetAsync(url, token);
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync(token);
        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: token);
        return ParseSummary(doc.RootElement);
    }

    internal static UsageStats? ParseSummary(JsonElement summary)
    {
        if (!summary.TryGetProperty("totals", out var totals)) return null;
        decimal cost = 0;
        if (totals.TryGetProperty("total_cost_usd", out var raw))
            decimal.TryParse(raw.ToString(), NumberStyles.Any, CultureInfo.InvariantCulture, out cost);
        return new(ResolveDisplayTokens(totals), cost);
    }

    internal static long ResolveDisplayTokens(JsonElement totals)
    {
        var hasBillable = TryGetLong(totals, "billable_total_tokens", out var billable);
        var hasTotal = TryGetLong(totals, "total_tokens", out var total);
        if (hasBillable && billable > 0) return billable;
        if (hasTotal && total > 0) return total;
        if (hasBillable) return billable;
        if (hasTotal) return total;
        return 0;
    }

    private static bool TryGetLong(JsonElement obj, string name, out long value)
    {
        value = 0;
        if (!obj.TryGetProperty(name, out var el)) return false;
        switch (el.ValueKind)
        {
            case JsonValueKind.Number:
                value = el.TryGetInt64(out var numeric) ? numeric : (long)el.GetDouble();
                return true;
            case JsonValueKind.String:
                return long.TryParse(
                    el.GetString(), NumberStyles.Any, CultureInfo.InvariantCulture, out value);
            default:
                return false;
        }
    }

    private static string TimeZoneQuery()
    {
        var offset = (int)DateTimeOffset.Now.Offset.TotalMinutes;
        var zone = TimeZoneInfo.TryConvertWindowsIdToIanaId(TimeZoneInfo.Local.Id, out var iana)
            ? $"&tz={Uri.EscapeDataString(iana)}" : "";
        return $"&tz_offset_minutes={offset}{zone}";
    }

    public static string FormatTokens(long n, bool chineseUnits)
    {
        if (chineseUnits) return FormatTokensChinese(n);
        if (n >= 1_000_000_000) return (n / 1_000_000_000d).ToString("0.0", CultureInfo.InvariantCulture) + "B";
        if (n >= 1_000_000) return (n / 1_000_000d).ToString("0.0", CultureInfo.InvariantCulture) + "M";
        if (n >= 1_000) return (n / 1_000d).ToString("0.0", CultureInfo.InvariantCulture) + "K";
        return n.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>Mirrors <c>formatChineseNumber</c> in dashboard/src/lib/format.ts: exact digits
    /// below 1万, then one decimal with a trailing ".0" dropped, carrying into the next unit
    /// when rounding reaches 10000 (99999999 → "1亿", not "10000万").</summary>
    public static string FormatTokensChinese(long n)
    {
        var sign = n < 0 ? "-" : "";
        var abs = Math.Abs((double)n);
        if (abs < 10_000) return sign + Math.Abs((decimal)n).ToString(CultureInfo.InvariantCulture);

        static double Round1(double v) => Math.Round(v, 1, MidpointRounding.AwayFromZero);
        string Text(double v, string unit) => sign + v.ToString("0.#", CultureInfo.InvariantCulture) + unit;

        if (abs >= 1e12) return Text(Round1(abs / 1e12), "万亿");
        if (abs >= 1e8)
        {
            var yi = Round1(abs / 1e8);
            return yi >= 10_000 ? Text(Round1(yi / 10_000), "万亿") : Text(yi, "亿");
        }
        var wan = Round1(abs / 1e4);
        return wan >= 10_000 ? Text(Round1(wan / 10_000), "亿") : Text(wan, "万");
    }
}
