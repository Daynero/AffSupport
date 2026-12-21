using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace Soty.AgentHost;

/// <summary>
/// «Start Soty when I sign in» on Windows — the host's side of the exchange described in
/// packages/shared/src/login-item.ts.
///
/// The per-user Run value used to be written only by the installer. The installer runs
/// elevated (PrivilegesRequired=admin), and an elevation with another account's credentials
/// writes HKCU of THAT account, so the person who uses Soty never got the value. Nothing
/// rewrote it afterwards, and nothing told anyone it was missing. The host now owns the
/// value: it runs as the signed-in person, applies their choice on every start and whenever
/// it changes, and reports what Windows says — including «turned off in Task Manager», which
/// lives in StartupApproved and which only the person can lift.
/// </summary>
internal sealed class LoginItem
{
  public const string PreferenceFileName = "login-item.json";
  public const string StateFileName = "login-item-state.json";
  /// <summary>The argument the Run value carries, so a start at sign-in knows it is one.</summary>
  public const string LoginArgument = "--login";

  private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
  private const string StartupApprovedKeyPath =
    @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

  private readonly string directory;
  private readonly string valueName;
  private readonly string executablePath;
  private readonly bool enabledByDefault;
  private string? lastWrittenState;

  public LoginItem(string directory, string valueName, string executablePath, bool enabledByDefault)
  {
    this.directory = directory;
    this.valueName = valueName;
    this.executablePath = executablePath;
    this.enabledByDefault = enabledByDefault;
  }

  public string Status { get; private set; } = "disabled";
  public string? Detail { get; private set; }

  /// <summary>The exact command the Run value must hold.</summary>
  public string ExpectedCommand => $"\"{executablePath}\" {LoginArgument}";

  /// <summary>
  /// On every start: the choice is applied whatever was applied before. A Run value that went
  /// missing is written back (Task Manager never deletes it, it only marks it), and one left
  /// by an installer for a person who said no is removed.
  /// </summary>
  public void ReconcileAtStart()
  {
    var preference = ReadPreference() ?? WriteDefaultPreference();
    Apply(preference);
  }

  /// <summary>On the host's timer: apply a new choice, then report what Windows says.</summary>
  public void Poll()
  {
    var preference = ReadPreference();
    if (preference is not null && preference.RequestId != ReadAppliedRequestId())
      Apply(preference);
    else
      Observe(preference?.RequestId ?? ReadAppliedRequestId());
  }

  /// <summary>The tray's own switch: the same file the page writes, then applied at once.</summary>
  public void SetFromTray(bool enabled)
  {
    var preference = new Preference(enabled, Guid.NewGuid().ToString(), "tray");
    WritePreference(preference);
    Apply(preference);
  }

  private void Apply(Preference preference)
  {
    string? writeFailure = null;
    try
    {
      using var run = Registry.CurrentUser.CreateSubKey(RunKeyPath, writable: true);
      var current = run.GetValue(valueName) as string;
      if (preference.Enabled)
      {
        if (!string.Equals(current, ExpectedCommand, StringComparison.OrdinalIgnoreCase))
          run.SetValue(valueName, ExpectedCommand, RegistryValueKind.String);
      }
      else if (current is not null)
      {
        run.DeleteValue(valueName, throwOnMissingValue: false);
      }
    }
    catch (Exception error) when (error is UnauthorizedAccessException or System.Security.SecurityException or IOException)
    {
      writeFailure = "write-failed";
    }
    Observe(preference.RequestId, writeFailure);
  }

  private void Observe(string? appliedRequestId, string? writeFailure = null)
  {
    string status;
    string? detail = null;
    try
    {
      using var run = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: false);
      var present = run?.GetValue(valueName) is string;
      if (!present) status = "disabled";
      else if (DisabledInTaskManager())
      {
        status = "blocked";
        detail = "task-manager";
      }
      else status = "enabled";
    }
    catch
    {
      status = "error";
      detail = "unknown";
    }
    if (writeFailure is not null)
    {
      status = "error";
      detail = writeFailure;
    }
    Status = status;
    Detail = detail;
    WriteState(status, detail, appliedRequestId);
  }

  /// <summary>
  /// Task Manager → Startup apps keeps the Run value and records the person's «Disabled» in
  /// StartupApproved: a 12-byte value whose first byte is odd when the entry is turned off.
  /// </summary>
  private bool DisabledInTaskManager()
  {
    using var approved = Registry.CurrentUser.OpenSubKey(StartupApprovedKeyPath, writable: false);
    return approved?.GetValue(valueName) is byte[] { Length: > 0 } bytes && (bytes[0] & 1) == 1;
  }

  // MARK: Files

  private sealed record Preference(bool Enabled, string RequestId, string ChangedBy);

  private string PreferencePath => Path.Combine(directory, PreferenceFileName);
  private string StatePath => Path.Combine(directory, StateFileName);

  private Preference? ReadPreference()
  {
    try
    {
      if (JsonNode.Parse(File.ReadAllText(PreferencePath)) is not JsonObject node) return null;
      if (node["version"]?.GetValue<int>() != 1) return null;
      var enabled = node["enabled"]?.GetValue<bool>();
      var requestId = node["requestId"]?.GetValue<string>();
      if (enabled is null || string.IsNullOrEmpty(requestId)) return null;
      return new Preference(enabled.Value, requestId, node["changedBy"]?.GetValue<string>() ?? "web");
    }
    catch
    {
      return null;
    }
  }

  private Preference WriteDefaultPreference()
  {
    var preference = new Preference(enabledByDefault, Guid.NewGuid().ToString(), "default");
    WritePreference(preference);
    return preference;
  }

  private void WritePreference(Preference preference) =>
    WriteAtomically(
      PreferencePath,
      new JsonObject
      {
        ["version"] = 1,
        ["enabled"] = preference.Enabled,
        ["requestId"] = preference.RequestId,
        ["changedAt"] = DateTimeOffset.UtcNow.ToString("o"),
        ["changedBy"] = preference.ChangedBy
      }.ToJsonString()
    );

  private string? ReadAppliedRequestId()
  {
    try
    {
      return JsonNode.Parse(File.ReadAllText(StatePath))?["appliedRequestId"]?.GetValue<string>();
    }
    catch
    {
      return null;
    }
  }

  private void WriteState(string status, string? detail, string? appliedRequestId)
  {
    // Written when something changed, not on every tick: the agent reads it, and a file
    // rewritten every three seconds would wear the disk for nothing.
    var identity = $"{status}|{detail}|{appliedRequestId}";
    if (identity == lastWrittenState && File.Exists(StatePath)) return;
    WriteAtomically(
      StatePath,
      new JsonObject
      {
        ["version"] = 1,
        ["status"] = status,
        ["detail"] = detail,
        ["appliedRequestId"] = appliedRequestId,
        ["observedAt"] = DateTimeOffset.UtcNow.ToString("o")
      }.ToJsonString()
    );
    lastWrittenState = identity;
  }

  private static void WriteAtomically(string file, string content)
  {
    try
    {
      Directory.CreateDirectory(Path.GetDirectoryName(file)!);
      var temporary = $"{file}.{Environment.ProcessId}.tmp";
      File.WriteAllText(temporary, content + "\n");
      File.Move(temporary, file, overwrite: true);
    }
    catch
    {
      // A support directory that cannot be written leaves the switch unconfirmed on the page;
      // Soty itself still starts.
    }
  }
}
