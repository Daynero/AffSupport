namespace Soty.AgentHost;

internal enum InterfaceLanguage { En, Uk }

/// <summary>One text in both languages, rendered when it is shown.</summary>
internal sealed record Phrase(string En, string Uk)
{
  public string In(InterfaceLanguage language) => language == InterfaceLanguage.Uk ? Uk : En;

  /// <summary>Text that is not ours to translate: numbers, system errors, the agent's output.</summary>
  public static Phrase AsIs(string text) => new(text, text);
}

/// <summary>
/// Every text a person can read in the Windows host. Keep the shape new("en", "uk"):
/// tests/windows-words.test.ts reads this file.
/// </summary>
internal static class Words
{
  // Tray menu and tooltip
  public static readonly Phrase OpenSoty = new("Open Soty", "Відкрити Soty");
  public static Phrase Version(string version, string build) => new($"Version {version} · build {build}", $"Версія {version} · збірка {build}");
  public static readonly Phrase StartAtSignIn = new("Start Soty when I sign in", "Запускати Soty під час входу");
  public static readonly Phrase StartAtSignInBlocked = new(
    "Start Soty when I sign in (off in Task Manager)",
    "Запускати Soty під час входу (вимкнено в диспетчері завдань)");
  public static Phrase Quit(string name) => new($"Quit {name}", $"Вийти з {name}");
  public static readonly Phrase Ready = new("ready", "працює");
  public static readonly Phrase Restarting = new("restarting", "перезапуск");

  // Start at sign-in
  public static readonly Phrase TurnedOffInTaskManager = new(
    "Soty is turned off in Task Manager → Startup apps. Turn Soty on there, and it starts when you sign in.",
    "Soty вимкнено в диспетчері завдань → «Автозавантаження». Увімкніть Soty там, і програма запускатиметься під час входу.");

  // Quit
  public static readonly Phrase StillProcessing = new(
    "Soty is still processing media. Quitting now marks the active job as interrupted; it can be retried safely later.\n\nQuit anyway?",
    "Soty ще обробляє файли. Якщо вийти зараз, поточне завдання перерветься. Потім його можна безпечно повторити.\n\nВсе одно вийти?");
  public static Phrase QuitQuestion(string name) => new($"Quit {name}?", $"Вийти з {name}?");

  // Updates
  public static Phrase DifferentBuildRunning(Phrase running, string version, string build, string api) => new(
    $"A different Agent build is still running ({running.En}).\nInstalled: {version}, build {build}, API {api}.\n\nRestarting activates the installed update. An active compression would be marked interrupted and can be retried safely.",
    $"Ще працює інша збірка Soty ({running.Uk}).\nВстановлено: {version}, збірка {build}, API {api}.\n\nПісля перезапуску запрацює встановлене оновлення. Поточне стиснення перерветься, і його можна буде безпечно повторити.");
  public static readonly Phrase RestartUpdatedQuestion = new("Restart the updated Agent?", "Перезапустити Soty після оновлення?");
  public static Phrase RestartToActivate(string build) => new(
    $"Restart now to activate build {build}? If compression is active, choose No to finish it first; the Agent will restart automatically afterward.",
    $"Перезапустити зараз, щоб увімкнути збірку {build}? Якщо триває стиснення, виберіть «Ні»: Soty завершить його і потім автоматично перезапуститься.");
  public static readonly Phrase UpdateInstalled = new("An Agent update was installed", "Встановлено оновлення Soty");
  public static readonly Phrase UpdateNotRestarted = new(
    "The installed update could not be restarted.",
    "Не вдалося перезапустити Soty після оновлення.");
  public static readonly Phrase HostPathUnknown = new("The host executable path is unknown.", "Невідомо, де лежить файл програми.");

  // Failures
  public static Phrase CouldNotStart(string name) => new($"{name} could not start", $"Не вдалося запустити {name}");
  public static readonly Phrase AnotherCopySilent = new(
    "Another copy owns the Agent lock but is not responding.",
    "Інша копія Soty вже запущена, але не відповідає.");
  public static Phrase QuitExistingAndOpen(string version) => new(
    $"Quit the existing tray Agent and open version {version} again.",
    $"Закрийте Soty через значок біля годинника й відкрийте версію {version} ще раз.");
  public static readonly Phrase ExistingNotReady = new("The existing Agent did not become ready.", "Soty вже запущено, але програма так і не запрацювала.");
  public static Phrase Running(Phrase running) => new($"Running: {running.En}.", $"Зараз працює: {running.Uk}.");
  public static readonly Phrase PreviousDidNotStop = new("The previous Agent did not stop.", "Попередня копія Soty не закрилася.");
  public static Phrase QuitPreviousAndOpen(string version) => new(
    $"Quit it from the tray (or end it in Task Manager), then open version {version} again.",
    $"Закрийте її через значок біля годинника (або в диспетчері завдань) і відкрийте версію {version} ще раз.");
  public static Phrase PortInUse(string port) => new(
    $"An old Agent process is still using port {port}.",
    $"Старий процес Soty досі займає порт {port}.");
  public static Phrase QuitOldAndRetry(Phrase running) => new(
    $"Running: {running.En}. Quit the old Agent and try again.",
    $"Зараз працює: {running.Uk}. Закрийте стару копію Soty і спробуйте ще раз.");
  public static readonly Phrase RuntimeUnavailable = new(
    "The bundled media runtime is unavailable.",
    "Бракує вбудованих медіакомпонентів.");
  public static Phrase ReinstallMissing(string files) => new(
    $"Reinstall Soty. Your local queue and original files are safe.\n\nMissing: {files}",
    $"Перевстановіть Soty. Локальна черга й оригінали файлів у безпеці.\n\nБракує: {files}");
  public static readonly Phrase RuntimeNotStarted = new(
    "The bundled agent runtime could not be started.",
    "Не вдалося запустити вбудований компонент Soty.");
  public static Phrase AgentExited(int status) => new(
    $"The local agent exited with status {status}.",
    $"Локальна частина Soty завершилася з кодом {status}.");
  public static readonly Phrase MediaEngineBlocked = new(
    "Windows blocked Soty's media engine.",
    "Windows заблокувала медіарушій Soty.");
  public static Phrase AllowBlocked(string files) => new(
    $"Blocked: {files}.\n\nOpen Windows Security → Protection history and allow the blocked Soty files, or ask your administrator to allow the Soty installation folder. Then start Soty again.",
    $"Заблоковано: {files}.\n\nВідкрийте «Безпека Windows» → «Журнал захисту» й дозвольте заблоковані файли Soty або попросіть адміністратора дозволити папку встановлення Soty. Потім запустіть Soty ще раз.");
  public static readonly Phrase DifferentAgentAnswered = new(
    "A different Agent answered the readiness check.",
    "На перевірку готовності відповіла інша копія Soty.");
  public static Phrase RunningExpected(Phrase running, string build) => new(
    $"Running: {running.En}; expected build {build}.",
    $"Зараз працює: {running.Uk}; очікувана збірка {build}.");
  public static readonly Phrase AgentNotReady = new("The local agent did not become ready.", "Локальна частина Soty так і не запрацювала.");

  // What is running, inside the texts above
  public static Phrase RunningBuild(Phrase version, Phrase build, Phrase api, Phrase source) => new(
    $"{version.En}, {build.En}, API {api.En}, source {source.En}",
    $"{version.Uk}, {build.Uk}, API {api.Uk}, код {source.Uk}");
  public static readonly Phrase LegacyVersion = new("legacy version", "стара версія");
  public static Phrase BuildNumber(string number) => new($"build {number}", $"збірка {number}");
  public static readonly Phrase UnknownBuild = new("unknown build", "невідома збірка");
  public static readonly Phrase UnknownApi = new("unknown", "невідомий");
  public static readonly Phrase UnknownSource = new("unknown source", "невідомий");
}
