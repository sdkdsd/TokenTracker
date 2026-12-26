using System.Globalization;
using Xunit;

namespace TokenTrackerWin;

public sealed class WindowBehaviorTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("tt-window-").FullName;
    public void Dispose() => Directory.Delete(_dir, true);

    [Fact]
    public void SystemLocaleUsesTheWindowsDisplayLanguageBeforeRegionalFormats()
    {
        var culture = CultureInfo.CurrentCulture;
        var uiCulture = CultureInfo.CurrentUICulture;
        try
        {
            CultureInfo.CurrentCulture = new CultureInfo("en-US");
            CultureInfo.CurrentUICulture = new CultureInfo("zh-TW");
            Assert.Equal("zh-TW", NativeLocalization.ResolveLocale("system"));
            Assert.Equal("Beenden", TrayStrings.For(NativeLocalization.ResolveLocale("de-DE")).Quit);
            Assert.Equal("退出", TrayStrings.For(NativeLocalization.ResolveLocale("zh-CN")).Quit);
        }
        finally
        {
            CultureInfo.CurrentCulture = culture;
            CultureInfo.CurrentUICulture = uiCulture;
        }
    }

    [Fact]
    public void OnlyRecognizedAppearancePreferencesAreRestored()
    {
        var legacy = Path.Combine(_dir, "native-settings.json");
        const string original = """{"Appearance":"glass","Other":"untouched"}""";
        File.WriteAllText(legacy, original);
        var settings = new LocalSettings(_dir);
        Assert.Equal("glass", settings.Get("tokentracker-appearance"));
        settings.Set("tokentracker-appearance", "classic");
        settings.Set("tokentracker-appearance", "unsupported");
        Assert.Equal("classic", new LocalSettings(_dir).Get("tokentracker-appearance"));
        Assert.Equal(original, File.ReadAllText(legacy));
    }

    [Theory]
    [InlineData("fr-FR")]
    [InlineData("fr_CA")]
    public void FrenchTrayFollowsLocalLanguagePreference(string tag)
    {
        Assert.Equal("fr", NativeLocalization.NormalizePreference(tag));
        Assert.Equal("Quitter", TrayStrings.For(NativeLocalization.ResolveLocale(tag)).Quit);
    }

    [Fact]
    public void DefaultsShowOnManualLaunchAndHideOnClose()
    {
        var options = new WindowBehavior(_dir);
        Assert.True(options.OpenOnFirstLaunch(false));
        Assert.False(options.OpenOnFirstLaunch(true));
        int hides = 0, quits = 0;
        options.RequestClose(() => hides++, () => quits++);
        Assert.Equal((1, 0), (hides, quits));
        Assert.Empty(Directory.EnumerateFileSystemEntries(_dir));
    }

    [Fact]
    public void OnlyExplicitOptInQueuesASingleQuit()
    {
        var options = new WindowBehavior(_dir);
        Assert.True(options.Set("quitOnClose", true));
        int hides = 0, quits = 0;
        options.RequestClose(() => hides++, () => quits++);
        options.RequestClose(() => hides++, () => quits++);
        Assert.Equal((0, 1), (hides, quits));
        Assert.True(options.OpenOnFirstLaunch(false));
    }

    [Fact]
    public void EachOptionSurvivesRestartWithoutChangingDisplayOrLegacySettings()
    {
        var legacy = Path.Combine(_dir, "native-settings.json");
        File.WriteAllText(legacy, """{"Theme":"dark"}""");
        var display = new LocalSettings(_dir);
        display.Set("tt.overviewPeriod", "day");
        display.Set("tt.overviewPeriod", "invalid");
        display.Set("tt:trend-view", "year");
        display.Set("tt:trend-view", "invalid");
        display.Set("quitOnClose", "true");
        var windowPath = Path.Combine(_dir, "window-preferences.json");
        File.WriteAllText(windowPath, """{"Extra":"keep"}""");
        Assert.True(new WindowBehavior(_dir).Set("launchSilently", true));
        var options = new WindowBehavior(_dir);
        Assert.False(options.OpenOnFirstLaunch(false));
        Assert.False(options.OpenOnFirstLaunch(true));
        Assert.False(options.QuitOnClose);
        Assert.True(options.Set("quitOnClose", true));
        var next = new WindowBehavior(_dir);
        Assert.True(next.QuitOnClose);
        Assert.True(next.StartSilently);
        Assert.False(next.Set("unknown", false));
        Assert.True(next.Set("launchSilently", false));
        Assert.True(new WindowBehavior(_dir).OpenOnFirstLaunch(false));
        Assert.True(new WindowBehavior(_dir).QuitOnClose);
        Assert.True(next.Set("quitOnClose", false));
        Assert.False(new WindowBehavior(_dir).QuitOnClose);
        Assert.Contains("\"Extra\":\"keep\"", File.ReadAllText(windowPath));
        Assert.Equal("day", new LocalSettings(_dir).Get("tt.overviewPeriod"));
        Assert.Equal("year", new LocalSettings(_dir).Get("tt:trend-view"));
        Assert.Null(new LocalSettings(_dir).Get("quitOnClose"));
        Assert.Equal("""{"Theme":"dark"}""", File.ReadAllText(legacy));
    }

    [Theory]
    [InlineData("{")]
    [InlineData("null")]
    [InlineData("{\"QuitOnClose\":\"true\"}")]
    public void InvalidFileIsPreservedAndCannotEnableQuit(string content)
    {
        var path = Path.Combine(_dir, "window-preferences.json");
        File.WriteAllText(path, content);
        var options = new WindowBehavior(_dir);
        Assert.False(options.Set("quitOnClose", true));
        Assert.False(options.QuitOnClose);
        Assert.Equal(content, File.ReadAllText(path));
    }
}
