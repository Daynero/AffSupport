using Soty.AgentHost;

// dotnet run --project tests/windows-language
// The same cases as packaging/MenuBar/Tests/Language/main.swift.

static void Check(bool condition, string name)
{
  if (condition) return;
  Console.Error.WriteLine($"FAILED {name}");
  Environment.Exit(1);
}

var directory = Directory.CreateTempSubdirectory("soty-language-").FullName;
var file = Path.Combine(directory, InterfaceLanguageSource.FileName);
var source = new InterfaceLanguageSource(directory);
Check(!source.Refresh() && source.Current == InterfaceLanguageSource.SystemLanguage, "the system's language until one is chosen");

foreach (var (code, language) in new[] { ("uk", InterfaceLanguage.Uk), ("en", InterfaceLanguage.En), ("uk", InterfaceLanguage.Uk) })
{
  var changes = source.Current != language;
  File.WriteAllText(file, $$"""{"version":1,"language":"{{code}}","changedAt":"2026-12-26T10:00:00.000Z"}""");
  Check(source.Refresh() == changes, "a change is told once");
  Check(source.Current == language && !source.Refresh(), "the chosen language");
}
Check(Words.OpenSoty.In(source.Current) == "Відкрити Soty", "the words follow it");

foreach (var broken in new[] { "", "{", "[]", """{"version":2,"language":"en"}""", """{"version":1,"language":"de"}""" })
{
  File.WriteAllText(file, broken);
  Check(!source.Refresh() && source.Current == InterfaceLanguage.Uk, $"a broken file changes nothing: {broken}");
}
Directory.Delete(directory, recursive: true);
Check(!source.Refresh() && source.Current == InterfaceLanguage.Uk, "neither does one that is gone");
Console.WriteLine("ok");
