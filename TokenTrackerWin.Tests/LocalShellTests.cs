using System.Text.Json;
using Xunit;

namespace TokenTrackerWin;

public sealed class LocalShellTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("tt-win-local-").FullName;
    public void Dispose() => Directory.Delete(_dir, true);

    [Fact]
    public void MigratesOnlyWhitelistedDisplayValuesAndKeepsLegacyBytes()
    {
        var original = """{"Theme":"system","Locale":"zh-CN","TokenUnitSystem":"chinese","Other":"untouched"}""";
        var path = Path.Combine(_dir, "native-settings.json");
        File.WriteAllText(path, original);
        var settings = new LocalSettings(_dir);
        Assert.Equal("system", settings.Get("tokentracker-theme"));
        Assert.Equal("zh-CN", settings.Get("tokentracker-locale"));
        Assert.Equal("chinese", settings.Get("tt.tokenUnitSystem"));
        Assert.Null(settings.Get("Other"));
        settings.Set("other-setting", "unused");
        settings.Set("tokentracker-theme", "light");
        var reloaded = new LocalSettings(_dir);
        Assert.Null(reloaded.Get("other-setting"));
        Assert.Equal("light", reloaded.Get("tokentracker-theme"));
        Assert.Equal("zh-CN", reloaded.Get("tokentracker-locale"));
        Assert.Equal(original, File.ReadAllText(path));
    }

    [Fact]
    public void OnlyAMissingCursorRequestsAnInitialFullScan()
    {
        Assert.False(StartupScan.NeedsFullScan(null));
        Assert.False(StartupScan.NeedsFullScan("relative"));
        Assert.True(StartupScan.NeedsFullScan(_dir));
        var tracker = Path.Combine(_dir, ".tokentracker", "tracker");
        Directory.CreateDirectory(tracker);
        Assert.True(StartupScan.NeedsFullScan(_dir));
        var file = Path.Combine(tracker, "cursors.json");
        File.WriteAllText(file, "{partial");
        Assert.False(StartupScan.NeedsFullScan(_dir));
        Assert.Equal("{partial", File.ReadAllText(file));
        File.WriteAllText(file, """{"version":1}""");
        Assert.False(StartupScan.NeedsFullScan(_dir));
    }

    [Fact]
    public void BrokenFilesAreNotOverwritten()
    {
        var path = Path.Combine(_dir, "local-preferences.json");
        File.WriteAllText(path, "{truncated");
        var settings = new LocalSettings(_dir);
        settings.Set("tokentracker-theme", "light");
        Assert.Equal("light", settings.Get("tokentracker-theme"));
        Assert.Equal("{truncated", File.ReadAllText(path));
    }

    [Theory]
    [InlineData("http://127.0.0.1:17680/settings", true)]
    [InlineData("http://localhost:17680/", false)]
    [InlineData("http://127.0.0.1:17681/", false)]
    [InlineData("http://user@127.0.0.1:17680/", false)]
    [InlineData("https://invalid.example/", false)]
    [InlineData("file:///test.html", false)]
    public void OnlyTheManagedOriginCanUseTheBridge(string url, bool expected)
    {
        const string origin = "http://127.0.0.1:17680";
        Assert.Equal(expected, LocalUsageExport.PermitsSource(url, origin, origin));
        Assert.Equal(expected, LocalUsageExport.PermitsSource(origin, url, origin));
    }

    private static JsonElement Message(string filename, string content = "{}") =>
        JsonSerializer.SerializeToElement(new { type = "saveLocalUsageExport", requestId = Guid.NewGuid(),
            filename, format = "json", content });

    [Fact]
    public void ExportsDoNotOverwriteEarlierFiles()
    {
        const string name = "tokentracker-local-0001.json";
        var first = LocalUsageExport.Save(Message(name), _dir);
        var second = LocalUsageExport.Save(Message(name, """{"rows":[]}"""), _dir);
        Assert.True(first.Saved && second.Saved);
        Assert.Equal(name, first.Filename);
        Assert.Equal("tokentracker-local-0001-1.json", second.Filename);
        Assert.Equal("{}", File.ReadAllText(Path.Combine(_dir, name)));
    }

    [Theory]
    [InlineData("../tokentracker-local-0001.json", "{}")]
    [InlineData("tokentracker-local-0001.json", "[]")]
    [InlineData("tokentracker-local-0001.json", "not-json")]
    [InlineData("tokentracker-local-0001.csv", "{}")]
    public void InvalidExportsCannotWriteFiles(string filename, string content)
    {
        Assert.Equal("invalid_export", LocalUsageExport.Save(Message(filename, content), _dir).ErrorCode);
        Assert.Empty(Directory.EnumerateFiles(_dir));
    }

    [Fact]
    public void SummaryUsesBillableWhenPresentAndFallsBackToRawTotals()
    {
        var first = JsonSerializer.SerializeToElement(new { totals = new {
            billable_total_tokens = "100", total_tokens = 250, total_cost_usd = "2.11" } });
        Assert.Equal(new UsagePoller.UsageStats(100, 2.11m), UsagePoller.ParseSummary(first));
        var second = JsonSerializer.SerializeToElement(new { totals = new {
            billable_total_tokens = 0, total_tokens = 250, total_cost_usd = 1.75 } });
        Assert.Equal(new UsagePoller.UsageStats(250, 1.75m), UsagePoller.ParseSummary(second));
    }
}
