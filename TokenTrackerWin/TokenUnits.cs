namespace TokenTrackerWin;

internal static class TokenUnits
{
    public const string SettingKey = "tokenUnitSystem";
    public const string Chinese = "chinese";
    public const string English = "english";

    public static string Normalize(string? value) =>
        string.Equals(value?.Trim(), Chinese, StringComparison.OrdinalIgnoreCase) ? Chinese : English;
}
