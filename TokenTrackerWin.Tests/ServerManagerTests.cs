using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Xunit;

namespace TokenTrackerWin;

// Do not touch a user's native diagnostic file or require Win32 job handles.
// The manager must also stop its child explicitly when a job isn't available.
internal static class Diag
{
    internal static void Log(string component, string message) { }
}

internal sealed class JobObject : IDisposable
{
    public bool Assign(nint processHandle) => false;
    public void Dispose() { }
}

public sealed class ServerManagerTests
{
    // A standalone protocol fixture validates the process boundary. Real CLI
    // replay and integration are covered by scripts/test-windows-package.cjs.
    private const string Fixture = """
        const http = require("node:http");
        const port = Number(process.argv[4]);
        if (process.argv[2] !== "serve" || process.argv[3] !== "--port" ||
            !process.argv.includes("--no-open") || !process.argv.includes("--no-sync") ||
            process.env.TOKENTRACKER_APP_SHELL !== "windows" ||
            process.env.TOKENTRACKER_NATIVE_SYNC_OWNER !== "windows-host") process.exit(1);
        const calls = [];
        http.createServer(async (req, res) => {
          if (req.url === "/fixture/exit") {
            res.end("stopping", () => process.exit(0));
            return;
          }
          if (req.url === "/api/local-auth") return res.end('{"token":"synthetic"}');
          if (req.url === "/functions/tokentracker-local-sync") {
            if (req.headers["x-tokentracker-local-auth"] !== "synthetic") return res.writeHead(401).end();
            let body = "";
            for await (const chunk of req) body += chunk;
            calls.push(JSON.parse(body));
          }
          res.end(JSON.stringify({ pid: process.pid, calls }));
        }).listen(port, "127.0.0.1");
        """;

    [Fact]
    public async Task LaunchesOnlyTheBundledEntryAndStopsItsChildWhenThePreferredPortIsBusy()
    {
        var dir = Directory.CreateTempSubdirectory("tt-shell-fixture-").FullName;
        using var busy = new TcpListener(IPAddress.Loopback, 17680);
        try
        {
            try { busy.Start(); }
            catch (SocketException) { /* Already unavailable. Never stop another listener. */ }
            var runtime = Path.Combine(dir, "EmbeddedServer");
            var bin = Directory.CreateDirectory(Path.Combine(runtime, "tokentracker", "bin")).FullName;
            var names = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
                .Where(Path.IsPathFullyQualified)
                .Select(folder => Path.Combine(folder, OperatingSystem.IsWindows() ? "node.exe" : "node"));
            var node = names.First(File.Exists);
            var embedded = Path.Combine(runtime, "node.exe");
            if (OperatingSystem.IsWindows()) File.Copy(node, embedded);
            else File.CreateSymbolicLink(embedded, node);
            File.WriteAllText(Path.Combine(bin, "tracker.js"), Fixture);

            using var manager = new ServerManager(dir);
            await manager.EnsureServerRunningAsync().WaitAsync(TimeSpan.FromSeconds(40));
            Assert.Equal(ServerManager.ServerStatus.Running, manager.Status);
            Assert.NotEqual(17680, manager.Port);
            Assert.StartsWith("http://127.0.0.1:", manager.BaseUrl);

            using var client = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false });
            var completed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            manager.SyncCompleted += () => completed.TrySetResult();
            manager.TriggerBackgroundSync();
            await completed.Task.WaitAsync(TimeSpan.FromSeconds(15));
            using var seen = JsonDocument.Parse(await client.GetStringAsync(manager.BaseUrl));
            var calls = seen.RootElement.GetProperty("calls");
            Assert.Equal(1, calls.GetArrayLength());
            Assert.True(calls[0].GetProperty("allLocalSources").GetBoolean());

            var recovered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            manager.StatusChanged += status =>
            {
                if (status == ServerManager.ServerStatus.Running) recovered.TrySetResult();
            };
            Assert.Equal("stopping", await client.GetStringAsync(manager.BaseUrl + "/fixture/exit"));
            await recovered.Task.WaitAsync(TimeSpan.FromSeconds(30));
            Assert.NotEqual(17680, manager.Port);
            using var restarted = JsonDocument.Parse(await client.GetStringAsync(manager.BaseUrl));
            var nextPid = restarted.RootElement.GetProperty("pid").GetInt32();
            Assert.NotEqual(seen.RootElement.GetProperty("pid").GetInt32(), nextPid);
            using var child = Process.GetProcessById(nextPid);
            manager.StopServer();
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(ServerManager.ServerStatus.Idle, manager.Status);
            await manager.EnsureServerRunningAsync();
            Assert.Equal(ServerManager.ServerStatus.Idle, manager.Status);
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public async Task MissingEmbeddedFilesNeverFallBackToAnotherInstallation()
    {
        var dir = Directory.CreateTempSubdirectory("tt-shell-missing-").FullName;
        try
        {
            using var manager = new ServerManager(dir);
            await manager.EnsureServerRunningAsync();
            Assert.Equal(ServerManager.ServerStatus.Failed, manager.Status);
            Assert.Contains("EmbeddedServer", manager.LastError);
        }
        finally { Directory.Delete(dir, true); }
    }
}
