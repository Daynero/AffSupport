using System.Diagnostics;
using Microsoft.Win32;

namespace Soty.AgentHost;

/// <summary>
/// Windows port of packaging/Launcher.swift: tray icon, single-instance lock, agent
/// lifecycle (spawn / readiness / crash restart), update handoff, and installed-build
/// monitoring. Finder-integration features have no Windows counterpart here and live
/// in a future Explorer shell extension.
/// </summary>
internal sealed class TrayApplication : ApplicationContext
{
  // Retry budgets copied from Launcher.swift (attempts x 250 ms unless noted).
  private const int MaxExistingInstanceAttempts = 20;
  private const int MaxHandoffAttempts = 48;
  private const int MaxPortWaitAttempts = 24;
  // Five minutes for an agent that is alive, as on macOS. 15 s was the whole budget once, and
  // a start at sign-in shares the disk with everything else Windows starts then, while
  // Defender scans node.exe and every module it loads. The host killed an agent that was a few
  // seconds from ready; after a crash that would repeat for as long as the computer is slow.
  private const int MaxReadinessAttempts = 1200;
  /// <summary>Half a minute of answers without ffmpeg, three probes of the agent, is no accident.</summary>
  private const int MaxBlockedToolsAttempts = 120;
  // The agent exits with 76 when it has drained its work for a coordinated update handoff.
  // Every other exit while this host lives is one nobody asked for, including Windows
  // termination statuses that cannot be expressed as the agent's EX_TEMPFAIL (75): the agent
  // is brought back by the rules in AgentRestart.cs.
  private const int UpdateHandoffExitCode = 76;

  private readonly NotifyIcon notifyIcon;
  private readonly AgentHealthClient healthClient = new();
  private readonly string nativeToken = NativeToken.Generate();
  private readonly string resourceRoot = AppContext.BaseDirectory;
  /// <summary>login, manual, update or install — see <see cref="StartReasonFrom"/>.</summary>
  private readonly string startReason;
  private readonly LoginItem loginItem;
  private ToolStripMenuItem? loginItemMenuItem;

  private readonly System.Windows.Forms.Timer startupTimer;
  private readonly System.Windows.Forms.Timer handoffTimer;
  private readonly System.Windows.Forms.Timer readinessTimer;
  private readonly System.Windows.Forms.Timer updateMonitorTimer;
  /// <summary>The one start waiting for its pause to end; enabled only while one is.</summary>
  private readonly System.Windows.Forms.Timer restartTimer;
  private readonly AgentRestartPolicy restartPolicy = new();

  private SynchronizationContext? uiContext;
  private Mutex? instanceLock;
  private bool ownsInstanceLock;
  private AgentProcess? agent;
  private bool agentReady;
  /// <summary>Set once, on the first start for this user (see <see cref="FirstLaunch"/>).</summary>
  private bool openSiteWhenReady;
  private bool isTerminating;
  private bool restartingIntoInstalledBuild;
  private string? warnedInstalledBuildId;
  private int handoffAttempts;
  private int portWaitAttempts;
  private int readinessAttempts;
  private int blockedToolsAttempts;
  /// <summary>«Open Soty» was chosen while no agent answered.</summary>
  private bool openInterfaceWhenAnswered;
  /// <summary>Set by another copy of Soty that somebody opened while this one runs.</summary>
  private EventWaitHandle? openedAgain;
  private RegisteredWaitHandle? openedAgainWait;
  /// <summary>The agent being started now replaces one that stopped by itself.</summary>
  private bool restartingAgent;
  /// <summary>When Windows last said the session is ending (tick count), or null.</summary>
  private long? sessionEndingAt;

  public TrayApplication(string[] args)
  {
    startReason = StartReasonFrom(args);
    loginItem = new LoginItem(
      FirstLaunch.SupportDirectory(HostConfig.SupportDirectoryName),
      HostConfig.ApplicationName,
      Environment.ProcessPath ?? Application.ExecutablePath,
      // On for released builds; a beta or dev build on a developer's machine is not.
      enabledByDefault: HostConfig.ReleaseChannel == "stable"
    );
    notifyIcon = BuildTrayIcon();

    handoffTimer = new System.Windows.Forms.Timer { Interval = 250 };
    handoffTimer.Tick += (_, _) => ContinueHandoff();
    readinessTimer = new System.Windows.Forms.Timer { Interval = 250 };
    readinessTimer.Tick += async (_, _) => await CheckReadinessAsync();
    updateMonitorTimer = new System.Windows.Forms.Timer { Interval = 3_000 };
    updateMonitorTimer.Tick += async (_, _) => await CheckInstalledBuildAsync();

    restartTimer = new System.Windows.Forms.Timer();
    restartTimer.Tick += async (_, _) => await RestartAgentNowAsync();
    SystemEvents.SessionEnding += OnSessionEnding;

    // Defer startup into the message loop so async continuations land on the
    // WinForms synchronization context (the applicationDidFinishLaunching analogue).
    startupTimer = new System.Windows.Forms.Timer { Interval = 1 };
    startupTimer.Tick += async (_, _) =>
    {
      startupTimer.Stop();
      await StartupAsync();
    };
    startupTimer.Start();
  }

  private NotifyIcon BuildTrayIcon()
  {
    var menu = new ContextMenuStrip();
    menu.Items.Add("Open Soty", null, (_, _) => OpenInterface());
    var versionItem = new ToolStripMenuItem(
      $"Version {HostConfig.ExpectedVersion} · build {HostConfig.ExpectedBuildNumber}"
    )
    {
      Enabled = false
    };
    menu.Items.Add(versionItem);
    loginItemMenuItem = new ToolStripMenuItem("Start Soty when I sign in") { CheckOnClick = false };
    loginItemMenuItem.Click += (_, _) => ToggleLoginItem();
    menu.Items.Add(loginItemMenuItem);
    menu.Opening += (_, _) => RefreshLoginItemMenu();
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add($"Quit {HostConfig.ApplicationName}", null, async (_, _) => await QuitRequestedAsync());

    return new NotifyIcon
    {
      Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application,
      Text = HostConfig.ApplicationName,
      ContextMenuStrip = menu,
      Visible = true
    };
  }

  private async Task StartupAsync()
  {
    uiContext = SynchronizationContext.Current;
    updateMonitorTimer.Start();
    if (AcquireInstanceLock())
    {
      ListenForAnotherCopy();
      // Asked before the agent starts: its first start writes the very state that says
      // Soty has run here before.
      openSiteWhenReady = DecideFirstLaunch();
      ReconcileLoginItem();
      portWaitAttempts = 0;
      await StartAgentWhenPortIsFreeAsync();
    }
    else if (Environment.GetEnvironmentVariable("AGENT_UPDATE_HANDOFF") == "1")
    {
      BeginHandoff();
    }
    else
    {
      await HandleExistingInstanceAsync(attempt: 0);
    }
  }

  // MARK: Single-instance lock (flock on macOS, named mutex on Windows)

  private bool AcquireInstanceLock()
  {
    if (ownsInstanceLock) return true;
    instanceLock ??= new Mutex(initiallyOwned: false, @"Local\" + HostConfig.InstanceLockName);
    try
    {
      ownsInstanceLock = instanceLock.WaitOne(TimeSpan.Zero);
    }
    catch (AbandonedMutexException)
    {
      // The previous owner died without releasing; ownership transferred to us.
      ownsInstanceLock = true;
    }
    return ownsInstanceLock;
  }

  private void ReleaseInstanceLock()
  {
    if (!ownsInstanceLock) return;
    ownsInstanceLock = false;
    try
    {
      instanceLock?.ReleaseMutex();
    }
    catch
    {
      // Wrong thread or already released; process exit frees the mutex regardless.
    }
  }

  // MARK: Existing-instance negotiation

  private static string OpenedAgainName => @"Local\" + HostConfig.InstanceLockName + "-opened-again";

  /// <summary>
  /// The page advises «open Soty» when the agent is silent. The copy opened then cannot start
  /// an agent of its own, so it asks the one that holds the lock, and goes.
  /// </summary>
  private void ListenForAnotherCopy()
  {
    if (openedAgain is not null) return;
    try
    {
      openedAgain = new EventWaitHandle(false, EventResetMode.AutoReset, OpenedAgainName);
      openedAgainWait = ThreadPool.RegisterWaitForSingleObject(
        openedAgain,
        (_, _) => uiContext?.Post(_ => EndRestartPause(), null),
        null,
        Timeout.Infinite,
        executeOnlyOnce: false
      );
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException or WaitHandleCannotBeOpenedException)
    {
      // The other copy then waits for the agent and explains itself, as it always did.
    }
  }

  private void StopListeningForAnotherCopy()
  {
    openedAgainWait?.Unregister(null);
    openedAgainWait = null;
    openedAgain?.Dispose();
    openedAgain = null;
  }

  /// <summary>False when the copy that holds the lock is an older one, or is already leaving.</summary>
  private static bool TellRunningCopy()
  {
    try
    {
      if (!EventWaitHandle.TryOpenExisting(OpenedAgainName, out var running)) return false;
      using (running) return running.Set();
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
    {
      return false;
    }
  }

  private async Task HandleExistingInstanceAsync(int attempt)
  {
    var health = await healthClient.ProbeAsync(TimeSpan.FromMilliseconds(500));
    if (isTerminating) return;
    // The copy that held the lock was on its way out: this one is the only one now.
    if (health is null && AcquireInstanceLock())
    {
      await StartupAsync();
      return;
    }
    // Nothing to explain to anybody: the running copy brings its agent up by itself.
    if ((health is null || !health.Ready && AgentHealthClient.MatchesExpectedBuild(health)) && TellRunningCopy())
    {
      ExitHost();
      return;
    }
    if (health is null)
    {
      if (attempt < MaxExistingInstanceAttempts)
      {
        await Task.Delay(250);
        if (!isTerminating) await HandleExistingInstanceAsync(attempt + 1);
        return;
      }
      ShowFailure(
        "Another copy owns the Agent lock but is not responding.",
        $"Quit the existing tray Agent and open version {HostConfig.ExpectedVersion} again."
      );
      return;
    }
    if (AgentHealthClient.MatchesExpectedBuild(health))
    {
      if (health.Ready)
      {
        ExitHost();
      }
      else if (attempt < MaxExistingInstanceAttempts)
      {
        await Task.Delay(250);
        if (!isTerminating) await HandleExistingInstanceAsync(attempt + 1);
      }
      else
      {
        ShowFailure(
          "The existing Agent did not become ready.",
          $"Running: {AgentHealthClient.Describe(health)}."
        );
      }
      return;
    }
    OfferRunningVersionRestart(health);
  }

  private void OfferRunningVersionRestart(AgentHealth health)
  {
    var choice = MessageBox.Show(
      $"""
      A different Agent build is still running ({AgentHealthClient.Describe(health)}).
      Installed: {HostConfig.ExpectedVersion}, build {HostConfig.ExpectedBuildNumber}, API {HostConfig.ExpectedApiVersion}.

      Restarting activates the installed update. An active compression would be marked interrupted and can be retried safely.
      """,
      "Restart the updated Agent?",
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Warning
    );
    if (choice != DialogResult.Yes)
    {
      ExitHost();
      return;
    }
    TerminateOtherHostInstances();
    BeginHandoff();
  }

  /// <summary>
  /// macOS asks other bundle instances to terminate gracefully; Windows has no such
  /// channel for a windowless tray process, so this kills sibling hosts started from
  /// the same executable path — and their agent children with them.
  /// The agent's own watchdog would also notice (AgentProcess passes
  /// AGENT_LAUNCHER_PID for exactly that), but it polls once a second, and until it
  /// fires the orphan still holds the port this instance is about to wait for.
  /// </summary>
  private static void TerminateOtherHostInstances()
  {
    var executablePath = Environment.ProcessPath;
    if (executablePath is null) return;
    var processName = Path.GetFileNameWithoutExtension(executablePath);
    foreach (var candidate in Process.GetProcessesByName(processName))
    {
      using (candidate)
      {
        if (candidate.Id == Environment.ProcessId) continue;
        try
        {
          if (string.Equals(
                candidate.MainModule?.FileName,
                executablePath,
                StringComparison.OrdinalIgnoreCase
              ))
          {
            candidate.Kill(entireProcessTree: true);
          }
        }
        catch
        {
          // Access denied or the process already exited; the handoff loop below
          // still waits for the lock with the same overall timeout budget.
        }
      }
    }
  }

  // MARK: Update handoff (new instance waits for the old one to release the lock)

  private void BeginHandoff()
  {
    handoffAttempts = 0;
    handoffTimer.Stop();
    handoffTimer.Start();
    ContinueHandoff();
  }

  private async void ContinueHandoff()
  {
    if (isTerminating) return;
    handoffAttempts += 1;
    if (AcquireInstanceLock())
    {
      handoffTimer.Stop();
      ListenForAnotherCopy();
      ReconcileLoginItem();
      portWaitAttempts = 0;
      await StartAgentWhenPortIsFreeAsync();
    }
    else if (handoffAttempts >= MaxHandoffAttempts)
    {
      handoffTimer.Stop();
      ShowFailure(
        "The previous Agent did not stop.",
        $"Quit it from the tray (or end it in Task Manager), then open version {HostConfig.ExpectedVersion} again."
      );
    }
  }

  // MARK: Agent lifecycle

  private async Task StartAgentWhenPortIsFreeAsync()
  {
    var health = await healthClient.ProbeAsync(TimeSpan.FromMilliseconds(350));
    if (isTerminating) return;
    if (health is not null)
    {
      OpenInterfaceIfAsked();
      portWaitAttempts += 1;
      if (portWaitAttempts < MaxPortWaitAttempts)
      {
        await Task.Delay(250);
        if (!isTerminating) await StartAgentWhenPortIsFreeAsync();
      }
      else
      {
        var message = $"An old Agent process is still using port {HostConfig.AgentPort}.";
        var details = $"Running: {AgentHealthClient.Describe(health)}. Quit the old Agent and try again.";
        // Another copy of Soty serves this port. After a crash that is no question for the
        // person: look again later, less and less often.
        if (restartingAgent) RecoverAgent(AgentRestartPolicy.Failure.Stopped, message, details);
        else ShowFailure(message, details);
      }
      return;
    }
    if (restartingAgent)
    {
      await Task.Run(() => AgentLeftovers.Stop(Path.Combine(resourceRoot, "runtime")));
      if (isTerminating) return;
    }
    SpawnAgent();
  }

  // MARK: Bringing a stopped agent back (rules: AgentRestart.cs)

  /// <summary>
  /// Quietly starts the agent again after a pause, or — when a restart cannot help — says why
  /// Soty cannot work.
  /// </summary>
  private void RecoverAgent(AgentRestartPolicy.Failure failure, string message, string details)
  {
    if (isTerminating || restartTimer.Enabled) return;
    var pause = restartPolicy.PauseAfter(
      failure,
      TimeSpan.FromMilliseconds(Environment.TickCount64),
      unattended: startReason == "login"
    );
    if (pause is not { } wait)
    {
      ShowFailure(message, details);
      return;
    }
    // Sign-out and shutdown end the agent before this host. A new one could not even load
    // then, and Windows would say so in a window; if the sign-out is called off, it starts.
    if (
      sessionEndingAt is { } ending
      && Environment.TickCount64 - ending < 60_000
      && wait < TimeSpan.FromSeconds(30)
    )
    {
      wait = TimeSpan.FromSeconds(30);
    }
    notifyIcon.Text = $"{HostConfig.ApplicationName} — restarting";
    restartTimer.Interval = (int)wait.TotalMilliseconds;
    restartTimer.Start();
  }

  private async Task RestartAgentNowAsync()
  {
    restartTimer.Stop();
    if (isTerminating || restartingIntoInstalledBuild || agent is not null) return;
    restartingAgent = true;
    portWaitAttempts = 0;
    await StartAgentWhenPortIsFreeAsync();
  }

  /// <summary>Somebody is waiting now: do not sit out the rest of a restart pause.</summary>
  private void EndRestartPause()
  {
    if (restartTimer.Enabled) _ = RestartAgentNowAsync();
  }

  private void OnSessionEnding(object sender, SessionEndingEventArgs arguments) =>
    sessionEndingAt = Environment.TickCount64;

  private void SpawnAgent()
  {
    // Two waits can end at the same moment; the agent that is already there is the one.
    if (agent is not null) return;
    agentReady = false;
    var missing = AgentProcess.MissingRuntimeFiles(resourceRoot);
    if (missing.Count > 0)
    {
      RecoverAgent(
        AgentRestartPolicy.Failure.FilesMissing,
        "The bundled media runtime is unavailable.",
        "Reinstall Soty. Your local queue and original files are safe.\n\n"
          + $"Missing: {string.Join(", ", missing)}"
      );
      return;
    }
    var child = new AgentProcess(
      resourceRoot,
      nativeToken,
      restartingAgent ? "restart" : startReason
    );
    child.Exited += exitCode => uiContext?.Post(_ => OnAgentExited(child, exitCode), null);
    try
    {
      child.Start();
    }
    catch (Exception error)
    {
      RecoverAgent(
        AgentRestartPolicy.Failure.Stopped,
        "The bundled agent runtime could not be started.",
        error.Message
      );
      return;
    }
    agent = child;
    BeginReadinessChecks();
  }

  /// <summary>
  /// Mirrors the terminationHandler in Launcher.swift, branch for branch. An exit code
  /// the agent uses to say something specific must not be read here as a crash.
  /// </summary>
  private async void OnAgentExited(AgentProcess exited, int exitCode)
  {
    // One that was already replaced, or stopped on purpose, has nothing more to say.
    if (isTerminating || !ReferenceEquals(exited, agent)) return;
    agentReady = false;
    readinessTimer.Stop();
    agent = null;
    var output = exited.OutputTail;
    // It has exited: this only lets go of its handles.
    exited.Stop();

    if (exitCode == UpdateHandoffExitCode)
    {
      // The agent accepted a coordinated update drain — it finished its work and
      // stepped aside on purpose. Reporting that as "exited with status 76" showed
      // the user a crash dialog and quit, in the middle of a successful update.
      if (InstalledBuildDiffers(await ReadInstalledReleaseAsync())) RestartIntoInstalledBuild();
      else ExitHost();
      return;
    }

    RecoverAgent(
      AgentRestartPolicy.Failure.Stopped,
      $"The local agent exited with status {exitCode}.",
      output
    );
  }

  /// <summary>The staged release.json beside this host, or null when unreadable.</summary>
  private async Task<InstalledRelease?> ReadInstalledReleaseAsync()
  {
    try
    {
      var payload = await File.ReadAllTextAsync(Path.Combine(resourceRoot, "release.json"));
      return System.Text.Json.JsonSerializer.Deserialize<InstalledRelease>(payload);
    }
    catch
    {
      return null;
    }
  }

  /// <summary>True when a different build is staged next to this host, waiting to run.</summary>
  private static bool InstalledBuildDiffers(InstalledRelease? installed) =>
    installed?.BuildId is not null
    && installed.SourceRevision is not null
    && (installed.BuildId != HostConfig.ExpectedBuildId
      || installed.SourceRevision != HostConfig.SourceRevision);

  private void BeginReadinessChecks()
  {
    readinessAttempts = 0;
    blockedToolsAttempts = 0;
    readinessTimer.Stop();
    readinessTimer.Interval = 250;
    readinessTimer.Start();
  }

  private async Task CheckReadinessAsync()
  {
    readinessAttempts += 1;
    var health = await healthClient.ProbeAsync(TimeSpan.FromSeconds(1));
    if (isTerminating || !readinessTimer.Enabled) return;
    if (health is not null && AgentHealthClient.MatchesExpectedBuild(health)) OpenInterfaceIfAsked();
    if (health is not null && AgentHealthClient.MatchesExpectedBuild(health) && health.Ready)
    {
      readinessTimer.Stop();
      agentReady = true;
      restartingAgent = false;
      restartPolicy.BecameReady(TimeSpan.FromMilliseconds(Environment.TickCount64));
      notifyIcon.Text = $"{HostConfig.ApplicationName} — ready";
      OpenSiteOnFirstLaunch();
    }
    else if (
      health is not null
      && AgentHealthClient.MatchesExpectedBuild(health)
      && health.Tools is { } tools
      && (!tools.Ffmpeg || !tools.Ffprobe)
    )
    {
      // One slow probe looks the same as a blocked file, and the agent asks again every 10 s.
      readinessAttempts = 0;
      blockedToolsAttempts += 1;
      if (blockedToolsAttempts < MaxBlockedToolsAttempts) return;
      if (restartingAgent || startReason == "login")
      {
        // Nobody waits for a window, and the page says what is wrong. Look less often.
        readinessTimer.Interval = 3_000;
        return;
      }
      readinessTimer.Stop();
      var blocked = new List<string>();
      if (!tools.Ffmpeg) blocked.Add("ffmpeg.exe");
      if (!tools.Ffprobe) blocked.Add("ffprobe.exe");
      ShowFailure(
        "Windows blocked Soty's media engine.",
        $"Blocked: {string.Join(", ", blocked)}.\n\n"
          + "Open Windows Security → Protection history and allow the blocked Soty files, "
          + "or ask your administrator to allow the Soty installation folder. Then start Soty again."
      );
    }
    else if (health is not null && !AgentHealthClient.MatchesExpectedBuild(health))
    {
      readinessTimer.Stop();
      // It took the port, so this agent is about to exit; its exit brings the next look.
      if (restartingAgent) return;
      ShowFailure(
        "A different Agent answered the readiness check.",
        $"Running: {AgentHealthClient.Describe(health)}; expected build {HostConfig.ExpectedBuildId}."
      );
    }
    else if (readinessAttempts >= MaxReadinessAttempts)
    {
      readinessTimer.Stop();
      var output = agent?.OutputTail ?? string.Empty;
      // Alive but never ready: it holds the port, so it has to go before another can start.
      agent?.Stop();
      agent = null;
      RecoverAgent(
        AgentRestartPolicy.Failure.NotReady,
        "The local agent did not become ready.",
        output
      );
    }
  }

  // MARK: Installed-build monitoring
  //
  // On macOS the Sparkle-less updater swaps Resources under the running bundle, so the
  // launcher polls release.json and relaunches itself into the new build. On Windows the
  // installer owns file replacement (a running .exe is locked), so the primary flow is
  // "installer stops the host, replaces files, starts the host". This monitor remains as
  // a safety net for payload-only updates (agent/, web/, release.json) staged next to a
  // still-running host.

  private async Task CheckInstalledBuildAsync()
  {
    if (isTerminating || restartingIntoInstalledBuild) return;
    // The same 3-second tick applies a choice made on the page and notices one made in
    // Task Manager. Only the copy that owns the lock speaks for this computer.
    if (ownsInstanceLock) PollLoginItem();
    var installed = await ReadInstalledReleaseAsync();
    if (!InstalledBuildDiffers(installed) || installed?.SourceRevision is null) return;

    var health = await healthClient.ProbeAsync(TimeSpan.FromSeconds(1));
    if (isTerminating || restartingIntoInstalledBuild) return;
    // Nothing runs while the agent is between a crash and its first answer after it.
    if (health?.Busy == false || restartTimer.Enabled || (health is null && restartingAgent))
    {
      RestartIntoInstalledBuild();
    }
    else
    {
      var sourcePrefix = installed.SourceRevision[..Math.Min(12, installed.SourceRevision.Length)];
      var installedIdentity = $"{installed.BuildId} · {sourcePrefix}";
      if (warnedInstalledBuildId != installedIdentity)
      {
        warnedInstalledBuildId = installedIdentity;
        OfferInstalledBuildRestart(installedIdentity);
      }
    }
  }

  private void OfferInstalledBuildRestart(string installedBuildId)
  {
    var choice = MessageBox.Show(
      $"Restart now to activate build {installedBuildId}? If compression is active, choose No to finish it first; the Agent will restart automatically afterward.",
      "An Agent update was installed",
      MessageBoxButtons.YesNo,
      MessageBoxIcon.Information
    );
    if (choice == DialogResult.Yes) RestartIntoInstalledBuild();
  }

  private void RestartIntoInstalledBuild()
  {
    if (restartingIntoInstalledBuild) return;
    restartingIntoInstalledBuild = true;
    try
    {
      var executablePath =
        Environment.ProcessPath
        ?? throw new InvalidOperationException("The host executable path is unknown.");
      var startInfo = new ProcessStartInfo(executablePath)
      {
        WorkingDirectory = resourceRoot,
        UseShellExecute = false
      };
      startInfo.Environment["AGENT_UPDATE_HANDOFF"] = "1";
      Process.Start(startInfo);
      ExitHost();
    }
    catch (Exception error)
    {
      restartingIntoInstalledBuild = false;
      ShowFailure("The installed update could not be restarted.", error.Message);
    }
  }

  // MARK: Start at sign-in

  /// <summary>
  /// How this host was started. The Run value carries <c>--login</c>; the installer's own
  /// start passes <c>--after-install</c>; a restart into a new build sets AGENT_UPDATE_HANDOFF.
  /// Anything else is a person opening Soty.
  /// </summary>
  private static string StartReasonFrom(string[] args)
  {
    if (Environment.GetEnvironmentVariable("AGENT_UPDATE_HANDOFF") == "1") return "update";
    if (args.Any(arg => string.Equals(arg, LoginItem.LoginArgument, StringComparison.OrdinalIgnoreCase)))
      return "login";
    if (args.Any(arg => string.Equals(arg, "--after-install", StringComparison.OrdinalIgnoreCase)))
      return "install";
    return "manual";
  }

  private void ReconcileLoginItem()
  {
    try
    {
      loginItem.ReconcileAtStart();
    }
    catch
    {
      // Never a reason for Soty not to start.
    }
  }

  private void PollLoginItem()
  {
    try
    {
      loginItem.Poll();
    }
    catch
    {
      // The next tick tries again.
    }
  }

  private void RefreshLoginItemMenu()
  {
    if (loginItemMenuItem is null) return;
    loginItemMenuItem.Checked = loginItem.Status == "enabled";
    loginItemMenuItem.Text =
      loginItem.Status == "blocked"
        ? "Start Soty when I sign in (off in Task Manager)"
        : "Start Soty when I sign in";
  }

  private void ToggleLoginItem()
  {
    if (loginItem.Status == "blocked")
    {
      MessageBox.Show(
        "Soty is turned off in Task Manager → Startup apps. Turn Soty on there, and it starts when you sign in.",
        HostConfig.ApplicationName,
        MessageBoxButtons.OK,
        MessageBoxIcon.Information
      );
      return;
    }
    try
    {
      loginItem.SetFromTray(loginItem.Status != "enabled");
    }
    catch
    {
      // The menu shows the state Windows reports on its next opening.
    }
    RefreshLoginItemMenu();
  }

  // MARK: Tray actions

  // The packaged web interface and Agent are built from the same contract. Opening the
  // loopback copy makes UI/Agent updates atomic and also avoids browser private-network
  // rules (same rationale as Launcher.swift).
  private void OpenInterface()
  {
    openInterfaceWhenAnswered = true;
    if (agentReady) OpenInterfaceIfAsked();
    else EndRestartPause();
  }

  /// <summary>
  /// Once something answers on the port; before that the browser would only show an error.
  /// </summary>
  private void OpenInterfaceIfAsked()
  {
    if (!openInterfaceWhenAnswered) return;
    openInterfaceWhenAnswered = false;
    try
    {
      Process.Start(new ProcessStartInfo
      {
        FileName = new Uri(HostConfig.AgentBaseUrl, "local").ToString(),
        UseShellExecute = true
      });
    }
    catch
    {
      // No registered browser; nothing sensible the tray can do.
    }
  }

  /// <summary>
  /// Never for a verification run (<c>NO_OPEN</c>) or the restart that finishes an update:
  /// neither is a person starting Soty for the first time.
  /// </summary>
  private static bool DecideFirstLaunch() =>
    FirstLaunch.Claim(
      FirstLaunch.SupportDirectory(HostConfig.SupportDirectoryName),
      suppressed: Environment.GetEnvironmentVariable("NO_OPEN") == "1"
        || Environment.GetEnvironmentVariable("AGENT_UPDATE_HANDOFF") == "1"
    );

  /// <summary>
  /// Once the agent answers, so the site that opens finds it at once instead of saying Soty
  /// is not installed for the second it takes to start. The site the build is configured
  /// for — production, next or beta — never a written-in address.
  /// </summary>
  private void OpenSiteOnFirstLaunch()
  {
    if (!openSiteWhenReady) return;
    openSiteWhenReady = false;
    var site = FirstLaunch.SiteUrl(HostConfig.PublicSiteOrigin);
    if (site is null) return;
    try
    {
      Process.Start(new ProcessStartInfo { FileName = site.ToString(), UseShellExecute = true });
    }
    catch
    {
      // No registered browser; the tray's Open Soty is still there.
    }
  }

  private async Task QuitRequestedAsync()
  {
    if (isTerminating) return;
    // Do not silently kill an active compression: check /health busy first and let the
    // user decide (macOS relies on the same busy flag before update restarts). Skip the
    // probe while the agent has not become ready — there is nothing to interrupt yet.
    var health = agentReady ? await healthClient.ProbeAsync(TimeSpan.FromSeconds(1)) : null;
    if (isTerminating) return;
    if (health?.Busy == true)
    {
      var choice = MessageBox.Show(
        "Soty is still processing media. Quitting now marks the active job as interrupted; it can be retried safely later.\n\nQuit anyway?",
        $"Quit {HostConfig.ApplicationName}?",
        MessageBoxButtons.YesNo,
        MessageBoxIcon.Warning
      );
      if (choice != DialogResult.Yes) return;
    }
    if (ownsInstanceLock) MarkQuitByPerson();
    ExitHost();
  }

  /// <summary>
  /// Read by the next agent (crash-resume.ts): only after this does unfinished work stay
  /// waiting. Signing out or shutting Windows down is not it.
  /// </summary>
  private static void MarkQuitByPerson()
  {
    try
    {
      var directory = FirstLaunch.SupportDirectory(HostConfig.SupportDirectoryName);
      File.WriteAllText(Path.Combine(directory, "quit-by-person"), "");
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
    {
      // The work then goes on at the next start, which loses nothing.
    }
  }

  private void ShowFailure(string message, string details)
  {
    if (isTerminating) return;
    MessageBox.Show(
      string.IsNullOrEmpty(details) ? message : $"{message}\n\n{details}",
      $"{HostConfig.ApplicationName} could not start",
      MessageBoxButtons.OK,
      MessageBoxIcon.Error
    );
    ExitHost();
  }

  private void ExitHost()
  {
    if (isTerminating) return;
    isTerminating = true;
    // First of all: a copy opened from now on has to wait for the lock, not leave it to this one.
    StopListeningForAnotherCopy();
    startupTimer.Stop();
    handoffTimer.Stop();
    readinessTimer.Stop();
    updateMonitorTimer.Stop();
    restartTimer.Stop();
    SystemEvents.SessionEnding -= OnSessionEnding;
    agent?.Stop();
    agent = null;
    ReleaseInstanceLock();
    notifyIcon.Visible = false;
    notifyIcon.Dispose();
    ExitThread();
  }

  protected override void Dispose(bool disposing)
  {
    if (disposing)
    {
      startupTimer.Dispose();
      handoffTimer.Dispose();
      readinessTimer.Dispose();
      updateMonitorTimer.Dispose();
      restartTimer.Dispose();
      instanceLock?.Dispose();
    }
    base.Dispose(disposing);
  }
}
