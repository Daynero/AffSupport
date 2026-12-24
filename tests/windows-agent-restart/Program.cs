using System.Diagnostics;
using Soty.AgentHost;
using Failure = Soty.AgentHost.AgentRestartPolicy.Failure;

// dotnet run --project tests/windows-agent-restart
// The same cases as packaging/MenuBar/Tests/AgentRestart/main.swift.

static void Check(bool condition, string name)
{
  if (condition) return;
  Console.Error.WriteLine($"FAILED {name}");
  Environment.Exit(1);
}
static TimeSpan At(double seconds) => TimeSpan.FromSeconds(seconds);
static bool Pauses(
  AgentRestartPolicy policy, double?[] expected, Failure failure = Failure.Stopped,
  double at = 0, bool unattended = false
) => expected.All(seconds =>
  policy.PauseAfter(failure, At(at), unattended)?.TotalSeconds == seconds);

var worked = new AgentRestartPolicy();
worked.BecameReady(At(0));
Check(Pauses(worked, [1, 5, 30, 120, 300, 300, 300]), "pauses grow and never end");

var steady = new AgentRestartPolicy();
steady.BecameReady(At(0));
Check(Pauses(steady, [1, 5, 30], at: 1), "first three");
steady.BecameReady(At(100));
Check(Pauses(steady, [120], at: 699), "a short life keeps the count");
steady.BecameReady(At(1000));
Check(Pauses(steady, [1, 5], at: 1600), "ten steady minutes start over");
Check(Pauses(steady, [30], at: 9000), "time spent stopped is not steady work");

Check(Pauses(new AgentRestartPolicy(), [1, 5, 30, null]), "a Soty that never came up says so");
Check(Pauses(new AgentRestartPolicy(), [1, 5, 30, 120, 300], unattended: true), "nobody to tell at sign-in");

var files = new AgentRestartPolicy();
Check(Pauses(files, [null], Failure.FilesMissing), "a broken install is said at once");
files.BecameReady(At(0));
Check(Pauses(files, [1, 5, 30, null], Failure.FilesMissing), "files replaced by an update return");

var slow = new AgentRestartPolicy();
Check(Pauses(slow, [null], Failure.NotReady), "never ready, somebody is waiting");
Check(Pauses(slow, [1], Failure.NotReady, unattended: true), "never ready at sign-in");
slow.BecameReady(At(0));
Check(Pauses(slow, [5], Failure.NotReady), "was ready before");

var root = Path.Combine(Path.GetTempPath(), "soty-restart", "runtime");
Check(AgentLeftovers.IsInside(root, Path.Combine(root, "bin", "ffmpeg.exe")), "inside");
Check(!AgentLeftovers.IsInside(root, root + "-other" + Path.DirectorySeparatorChar + "ffmpeg.exe"), "a neighbour folder");
Check(!AgentLeftovers.IsInside(root, null), "no path");

if (OperatingSystem.IsWindows())
{
  // A stand-in for an encoder left by a killed agent, and the same program run from elsewhere.
  var bin = Path.Combine(root, "bin");
  Directory.CreateDirectory(bin);
  var ping = Path.Combine(Environment.SystemDirectory, "PING.EXE");
  var bundled = Path.Combine(bin, "soty-ping.exe");
  File.Copy(ping, bundled, overwrite: true);
  Process Run(string file) =>
    Process.Start(new ProcessStartInfo(file, "-n 60 127.0.0.1") { UseShellExecute = false, RedirectStandardOutput = true })!;
  using var left = Run(bundled);
  using var foreign = Run(ping);
  Thread.Sleep(500);
  Check(AgentLeftovers.Stop(root) == 1, "one leftover stopped");
  Check(left.HasExited, "the leftover is gone");
  Check(!foreign.HasExited, "somebody else's program is not");
  foreign.Kill();
  Directory.Delete(Path.GetDirectoryName(root)!, recursive: true);
}
Console.WriteLine("ok");
