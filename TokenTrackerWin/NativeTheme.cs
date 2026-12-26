using Microsoft.Win32;

namespace TokenTrackerWin;

internal static class NativeTheme
{
    public const string PreferenceKey = "tokentracker-theme";
    public const string SystemPreference = "system";
    public const string LightPreference = "light";
    public const string DarkPreference = "dark";

    public static string NormalizePreference(string? value)
    {
        var raw = (value ?? "").Trim().ToLowerInvariant();
        return raw switch
        {
            LightPreference => LightPreference,
            DarkPreference => DarkPreference,
            SystemPreference => SystemPreference,
            _ => SystemPreference,
        };
    }

    public static bool ResolveIsLight(string? preference)
    {
        return NormalizePreference(preference) switch
        {
            LightPreference => true,
            DarkPreference => false,
            _ => IsWindowsAppLightTheme(),
        };
    }

    private static bool IsWindowsAppLightTheme()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return (key?.GetValue("AppsUseLightTheme") as int?) == 1;
        }
        catch
        {
            return false;
        }
    }
}
