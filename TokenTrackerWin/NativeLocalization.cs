using System.Globalization;
using System.Text.RegularExpressions;

namespace TokenTrackerWin;

internal static partial class NativeLocalization
{
    public const string PreferenceKey = "tokentracker-locale";
    public const string SystemPreference = "system";
    public const string EnglishLocale = "en";
    public const string ChineseLocale = "zh-CN";
    public const string TraditionalChineseLocale = "zh-TW";
    public const string JapaneseLocale = "ja";
    public const string KoreanLocale = "ko";
    public const string GermanLocale = "de";
    public const string FrenchLocale = "fr";

    public static string NormalizePreference(string? value)
    {
        var raw = (value ?? "").Trim();
        if (raw.Length == 0) return SystemPreference;
        if (raw.Equals(SystemPreference, StringComparison.OrdinalIgnoreCase)) return SystemPreference;
        return Classify(raw);
    }

    public static string ResolveLocale(string? preference)
    {
        var normalized = NormalizePreference(preference);
        if (normalized != SystemPreference) return normalized;

        // Follow Windows display language even if regional number formats differ.
        var primary = CultureInfo.CurrentUICulture.Name;
        if (string.IsNullOrWhiteSpace(primary))
        {
            primary = CultureInfo.CurrentCulture.Name;
        }
        return Classify(primary);
    }

    private static string Classify(string tag)
    {
        if (ZhRegex().IsMatch(tag))
        {
            return TraditionalZhRegex().IsMatch(tag) ? TraditionalChineseLocale : ChineseLocale;
        }
        if (JaRegex().IsMatch(tag)) return JapaneseLocale;
        if (KoRegex().IsMatch(tag)) return KoreanLocale;
        if (DeRegex().IsMatch(tag)) return GermanLocale;
        if (FrRegex().IsMatch(tag)) return FrenchLocale;
        return EnglishLocale;
    }

    [GeneratedRegex(@"^zh([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex ZhRegex();

    [GeneratedRegex(@"^zh[-_](hant|tw|hk|mo)([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex TraditionalZhRegex();

    [GeneratedRegex(@"^ja([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex JaRegex();

    [GeneratedRegex(@"^ko([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex KoRegex();

    [GeneratedRegex(@"^de([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex DeRegex();

    [GeneratedRegex(@"^fr([-_]|$)", RegexOptions.IgnoreCase)]
    private static partial Regex FrRegex();
}
