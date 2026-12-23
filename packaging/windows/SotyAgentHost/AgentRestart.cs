using System.Diagnostics;

namespace Soty.AgentHost;

/// <summary>
/// When the tray host brings the local agent back by itself, and when it has to say that it
/// cannot. The macOS host keeps the same rules in packaging/MenuBar/AgentRestart.swift —
/// change both.
///
/// The person is never asked about an agent that stopped: background work simply goes on. A
/// window is left for the one case a restart cannot help — a Soty that never came up here.
/// </summary>
internal sealed class AgentRestartPolicy
{
  internal enum Failure
  {
    /// <summary>The agent's process ended, or could not be started at all.</summary>
    Stopped,
    /// <summary>Bundled files are missing. They also vanish for a moment during an update.</summary>
    FilesMissing,
    /// <summary>Alive, but never ready within its whole startup budget.</summary>
    NotReady
  }

  /// <summary>Before each restart in a row; the last one repeats for as long as it takes.</summary>
  internal static readonly TimeSpan[] Pauses =
  {
    TimeSpan.FromSeconds(1),
    TimeSpan.FromSeconds(5),
    TimeSpan.FromSeconds(30),
    TimeSpan.FromSeconds(120),
    TimeSpan.FromSeconds(300)
  };

  /// <summary>Restarts tried before a Soty that was never ready says so.</summary>
  internal const int QuietAttempts = 3;

  /// <summary>An agent that served this long was healthy: its next stop starts the pauses over.</summary>
  internal static readonly TimeSpan SteadyAfter = TimeSpan.FromMinutes(10);

  private TimeSpan? readySince;

  /// <summary>Restarts since the agent last worked steadily.</summary>
  public int Attempts { get; private set; }

  public bool EverReady { get; private set; }

  /// <param name="now">Any clock that only goes forward.</param>
  public void BecameReady(TimeSpan now)
  {
    EverReady = true;
    readySince = now;
  }

  /// <summary>The pause before the next start, or null when a restart no longer makes sense.</summary>
  /// <param name="unattended">Started at sign-in, so nobody is waiting for a window.</param>
  public TimeSpan? PauseAfter(Failure failure, TimeSpan now, bool unattended)
  {
    if (readySince is { } since && now - since >= SteadyAfter) Attempts = 0;
    readySince = null;
    var hopeless = failure switch
    {
      Failure.FilesMissing => !EverReady || Attempts >= QuietAttempts,
      Failure.NotReady => !EverReady && !unattended,
      _ => !EverReady && !unattended && Attempts >= QuietAttempts
    };
    if (hopeless) return null;
    var pause = Pauses[Math.Min(Attempts, Pauses.Length - 1)];
    Attempts += 1;
    return pause;
  }
}

/// <summary>
/// What a killed agent leaves running. Windows does not end children with their parent, so an
/// encoder or a transcriber would go on writing the very file the next agent is about to make
/// again. Asked only between a crash and the restart, when this host holds the instance lock
/// and nothing answers on the port: whatever still runs from the bundled runtime is a leftover.
/// </summary>
internal static class AgentLeftovers
{
  public static int Stop(string runtimeRoot)
  {
    var stopped = 0;
    foreach (var name in ProgramNames(runtimeRoot))
    {
      foreach (var candidate in Process.GetProcessesByName(name))
      {
        using (candidate)
        {
          try
          {
            if (!IsInside(runtimeRoot, candidate.MainModule?.FileName)) continue;
            candidate.Kill();
            candidate.WaitForExit(2_000);
            stopped += 1;
          }
          catch
          {
            // Somebody else's process, or one that has just ended by itself.
          }
        }
      }
    }
    return stopped;
  }

  internal static bool IsInside(string root, string? file)
  {
    if (string.IsNullOrEmpty(file)) return false;
    var folder = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root)) + Path.DirectorySeparatorChar;
    return Path.GetFullPath(file).StartsWith(folder, StringComparison.OrdinalIgnoreCase);
  }

  private static IReadOnlyCollection<string> ProgramNames(string runtimeRoot)
  {
    try
    {
      return Directory
        .EnumerateFiles(runtimeRoot, "*.exe", SearchOption.AllDirectories)
        .Select(file => Path.GetFileNameWithoutExtension(file))
        .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }
    catch
    {
      return Array.Empty<string>();
    }
  }
}
