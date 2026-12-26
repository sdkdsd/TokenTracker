namespace TokenTrackerWin;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var background = args.Contains(LaunchAtStartup.StartupArgument, StringComparer.OrdinalIgnoreCase);
        // Share the legacy mutex to avoid running two writers against the same ledger.
        using var mutex = new Mutex(true, "TokenTracker.Windows.Tray.SingleInstance", out var primary);
        if (!primary)
        {
            if (!background && !SingleInstance.Activate())
                MessageBox.Show("Close the running version of TokenTracker before starting this build.",
                    Constants.AppDisplayName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        using var tray = new TrayApplicationContext();
        using var lifetime = new CancellationTokenSource();
        SingleInstance.StartListener(tray.RequestActivation, lifetime.Token);
        if (tray.Behavior.OpenOnFirstLaunch(background)) tray.RequestActivation();
        try { Application.Run(tray); }
        finally { lifetime.Cancel(); }
    }
}
