using System.IO.Pipes;

namespace TokenTrackerWin;

internal static class SingleInstance
{
    private const string PipeName = "TokenTracker.Windows.Local.Activate";

    public static bool Activate()
    {
        try
        {
            using var client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out, PipeOptions.CurrentUserOnly);
            client.Connect(1500);
            client.WriteByte(1);
            return true;
        }
        catch { return false; }
    }

    public static void StartListener(Action onActivate, CancellationToken token)
    {
        _ = Task.Run(async () =>
        {
            var buffer = new byte[1];
            while (!token.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(PipeName, PipeDirection.In, 1,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    await server.WaitForConnectionAsync(token);
                    using var read = CancellationTokenSource.CreateLinkedTokenSource(token);
                    read.CancelAfter(TimeSpan.FromSeconds(2));
                    if (await server.ReadAsync(buffer, read.Token) == 1 && buffer[0] == 1) onActivate();
                }
                catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
                catch { await Task.Delay(300, token); }
            }
        }, token);
    }
}
