using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Soty.AgentHost;

/// <summary>
/// The language the host speaks: the one the agent wrote to interface-language.json in the
/// support directory, or the system's while there is none.
/// </summary>
internal sealed class InterfaceLanguageSource
{
  public const string FileName = "interface-language.json";
  private const int MaxFileBytes = 4096;
  private const int UkrainianPrimaryLanguage = 0x22;

  private readonly string path;
  private InterfaceLanguage? chosen;

  public InterfaceLanguageSource(string directory)
  {
    path = Path.Combine(directory, FileName);
  }

  /// <summary>
  /// Asked of Windows itself: with InvariantGlobalization, CultureInfo cannot tell.
  /// </summary>
  public static InterfaceLanguage SystemLanguage { get; } =
    (GetUserDefaultUILanguage() & 0x3FF) == UkrainianPrimaryLanguage
      ? InterfaceLanguage.Uk
      : InterfaceLanguage.En;

  public InterfaceLanguage Current => chosen ?? SystemLanguage;

  /// <summary>Reads the file again; true when <see cref="Current"/> changed.</summary>
  public bool Refresh()
  {
    var before = Current;
    try
    {
      // Sharing everything: the agent may be replacing the file at this very moment.
      using var stream = new FileStream(
        path,
        FileMode.Open,
        FileAccess.Read,
        FileShare.ReadWrite | FileShare.Delete
      );
      if (stream.Length > MaxFileBytes) return false;
      using var reader = new StreamReader(stream);
      if (JsonNode.Parse(reader.ReadToEnd()) is not JsonObject node) return false;
      chosen = Choice(node);
    }
    catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
    {
      chosen = null;
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
    {
      // Broken or half written: the last known language stays.
    }
    return Current != before;
  }

  private static InterfaceLanguage? Choice(JsonObject node)
  {
    if (node["version"] is not JsonValue version || !version.TryGetValue(out int number) || number != 1)
      return null;
    if (node["language"] is not JsonValue language || !language.TryGetValue(out string? code))
      return null;
    return code switch
    {
      "uk" => InterfaceLanguage.Uk,
      "en" => InterfaceLanguage.En,
      _ => null
    };
  }

  [DllImport("kernel32.dll")]
  private static extern ushort GetUserDefaultUILanguage();
}
