namespace TokenTrackerWin;

internal static class StartupScan
{
    // Background scans also check the archive inventory. Only a missing cursor identifies
    // an uninitialized installation. A read error must not force migration.
    public static bool NeedsFullScan(string? profile)
    {
        if (string.IsNullOrWhiteSpace(profile) || !Path.IsPathFullyQualified(profile)) return false;
        try
        {
            _ = File.GetAttributes(Path.Combine(profile, ".tokentracker", "tracker", "cursors.json"));
            return false;
        }
        catch (FileNotFoundException) { return true; }
        catch (DirectoryNotFoundException) { return true; }
        catch (UnauthorizedAccessException) { return false; }
        catch (IOException) { return false; }
    }
}
