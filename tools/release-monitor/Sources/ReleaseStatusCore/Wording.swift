import Foundation

/// Everything the monitor says, in Ukrainian, short.
public enum Wording {
  /// One sentence for a failed step. The runner's subject is a command line
  /// plus a log tail; the owner gets what went wrong, the subject goes to "Деталі".
  public static func failure(stepId: String?, code: String?, subject: String?) -> String {
    let text = subject ?? ""
    let has = { (needle: String) in text.range(of: needle, options: .caseInsensitive) != nil }
    if code == "RELEASE_CANCELLED" { return "Реліз скасовано." }
    if code == "MACOS_CI_FAILED" { return "Збірка Mac на GitHub не пройшла." }
    if has("is running on port") || has("EADDRINUSE") {
      return "Порт бети зайнятий іншою програмою, тож збірку зупинено."
    }
    if has("No verified packaged runtime") { return "Для збірки бети бракує готового застосунку Soty." }
    if has("Promotion check against beta") { return "Код релізу не збігається з гілкою beta." }
    if has("DEPENDENCIES_DIFFER") || has("lockfile") {
      return "Залежності в робочій копії не ті, що в релізі."
    }
    if has(".pem") || has("config/keys") { return "Бракує ключа для підпису чи перевірки." }
    if has("watch-github-run") || has("/actions/runs/") { return "Збірка Windows на GitHub не пройшла." }
    if has("ls-remote") || has("ECONNRESET") || has("ETIMEDOUT") || has("ENOTFOUND") || has("network") {
      return "Збій мережі."
    }
    if code == "TIMEOUT" || has("timed out") { return "Етап «\(StepCatalog.info(stepId ?? "").title)» не вклався в час." }
    return "Не вдався етап «\(StepCatalog.info(stepId ?? "").title)»."
  }

  /// The runner's subject without the command that ran, trimmed for a popover.
  public static func excerpt(_ subject: String?) -> String? {
    guard let subject, !subject.isEmpty else { return nil }
    let afterCommand = subject.components(separatedBy: " — ").dropFirst().joined(separator: " — ")
    let body = (afterCommand.isEmpty ? subject : afterCommand)
      .replacingOccurrences(of: "\u{1B}\\[[0-9;]*m", with: "", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return body.count > 400 ? String(body.prefix(400)) + "…" : body
  }

  /// The one line about the Mac: "Mac зайнятий ~8 хв (бета)", or when it
  /// starts a little later, "За ~4 хв Mac буде зайнятий ~8 хв (бета)".
  public static func macBusy(_ busy: MacBusy?) -> String? {
    guard let busy else { return nil }
    let what = " (\(busyLabel[busy.stepId] ?? StepCatalog.info(busy.stepId).title.lowercasedFirst))"
    if busy.startsIn < 60 { return "Mac зайнятий ~\(duration(busy.seconds))\(what)" }
    return "За ~\(duration(busy.startsIn)) Mac буде зайнятий ~\(duration(busy.seconds))\(what)"
  }

  static let busyLabel: [String: String] = [
    "candidate_gate": "тести", "beta_package": "бета", "beta_verify": "бета", "backend_beta": "бета",
    "manifest_beta_verify": "бета", "macos_package": "Mac-збірка", "deploy": "сайт"
  ]

  /// A sentence cut to its first clause, at most six words and `characters`
  /// long, at a word boundary, for a one-line pill; the tooltip carries it whole.
  public static func clause(_ sentence: String?, characters: Int = .max) -> String {
    guard let sentence, !sentence.isEmpty else { return "" }
    let first = sentence.split(whereSeparator: { ":;—".contains($0) }).first.map(String.init) ?? sentence
    let all = first.trimmingCharacters(in: CharacterSet(charactersIn: " .")).split(separator: " ")
    var words = Array(all.prefix(6))
    while words.count > 1, words.joined(separator: " ").count > characters { words.removeLast() }
    return words.joined(separator: " ").lowercasedFirst + (words.count < all.count ? "…" : "")
  }

  /// A reason in at most `characters`, for one red line: the monitor's own
  /// sentences have a short form; a platform build is named by its platform
  /// ("Windows на GitHub не пройшла"); anything else is cut at a word.
  public static func brief(_ reason: String?, characters: Int = 30) -> String {
    guard let reason, !reason.isEmpty else { return "" }
    let first = (reason.split(whereSeparator: { ":;—".contains($0) }).first.map(String.init) ?? reason)
      .trimmingCharacters(in: CharacterSet(charactersIn: " ."))
    if let known = briefs.first(where: { first.hasPrefix($0.key) })?.value { return known }
    var text = first
    for noun in ["Перевірка ", "Збірка "] where text.hasPrefix(noun + "Windows") || text.hasPrefix(noun + "Mac") {
      text = String(text.dropFirst(noun.count))
    }
    if text.hasPrefix("Етап «") && text.hasSuffix("не вклався в час") { return "Етап не вклався в час" }
    if text.hasPrefix("Не вдався етап") { return "Етап не вдався" }
    if text.hasPrefix("Від процесу релізу немає звістки") { return "Реліз мовчить" }
    return text.count <= characters ? text : clause(text, characters: characters).capitalizedFirst
  }

  static let briefs: [String: String] = [
    "Порт бети зайнятий": "Порт бети зайнятий",
    "Для збірки бети бракує": "Бракує застосунку для бети",
    "Код релізу не збігається": "Код не збігається з beta",
    "Залежності в робочій копії": "Не ті залежності",
    "Бракує ключа": "Бракує ключа",
    "Процес релізу відмовився": "Реліз не стартував",
    "Процес релізу зупинився": "Реліз зупинився",
  ]

  /// How earlier runs fared past the verdict, without promising more.
  public static func odds(_ outOfTen: Int) -> String {
    let noun = (2...4).contains(outOfTen) ? "релізи" : outOfTen == 1 ? "реліз" : "релізів"
    return "Так доходили ≈ \(outOfTen) \(noun) з 10."
  }

  /// The overnight "go", after the big "Можна йти".
  public static func go(finish: String?, odds outOfTen: Int) -> String {
    let finishLine = finish.map { ", готово ≈ о \($0)" } ?? ""
    return "Усе, що раніше ламалось, перевірено. Далі — без тебе\(finishLine). \(odds(outOfTen))"
  }

  public static func wait(code: String?) -> String {
    switch code {
    case "RESOURCE_INSUFFICIENT": return "Бракує вільної пам'яті — чекаю"
    default: return "Mac зайнятий іншими задачами — чекаю, поки звільниться"
    }
  }

  public static func stepDetail(_ stepId: String, remote: Bool, substep: String? = nil, laned: Bool = false) -> String? {
    switch stepId {
    case "windows_smoke", "publish": return remote ? "Windows збирається на GitHub" : "Запускаю збірку Windows на GitHub"
    case "macos_package":
      if remote { return "Mac збирається на GitHub" }
      let arch = substep.map { $0.hasSuffix("x64") ? " Intel" : $0.hasSuffix("arm64") ? " ARM" : "" } ?? ""
      switch substep.map({ String($0.prefix { $0 != "-" }) }) {
      case "download": return "Забираю збірку\(arch) з GitHub"
      case "notarize": return "Apple перевіряє збірку\(arch)"
      case "sign", "seal", "archive", "native": return "Підписую збірку\(arch)"
      case "package": return "Збираю DMG\(arch)"
      case "verify": return "Перевіряю збірку\(arch)"
      default: return laned ? "Підпис і перевірка в Apple" : "Збірка, підпис і перевірка в Apple"
      }
    case "candidate_gate": return "Формат, типи й тести коду"
    case "deploy": return "Новий сайт іде на next"
    default: return nil
    }
  }

  /// "ARM" or "Intel" for a Mac target ("macos-x64").
  static func architecture(_ target: String) -> String {
    target.hasSuffix("x64") ? "Intel" : target.hasSuffix("arm64") ? "ARM" : target
  }

  /// `macos_scratch_waiting`: one target waits for another's room on the internal disk.
  public static func scratchWait(_ event: JournalEvent) -> String {
    let holders = (event.waitingFor ?? []).map(architecture)
    let me = event.target.map(architecture) ?? "Збірка"
    return holders.isEmpty ? "\(me) чекає місця на диску" : "\(me) чекає, поки \(holders.joined(separator: " і ")) звільнить диск"
  }

  /// Why a target's app went to LaCie, from the runner's numbers; its own
  /// `reason` is English and for people reading the journal.
  public static func scratchSlowWhy(_ event: JournalEvent) -> String? {
    guard let free = event.freeBytes else {
      guard let reason = event.reason else { return nil }
      return reason.contains("GB free") ? "на внутрішньому диску замало місця" : "внутрішній диск не вдалося використати"
    }
    let usable = max(0, free - (event.promisedBytes ?? 0))
    let gb = String(format: "%.1f", usable / 1e9).replacingOccurrences(of: ".", with: ",")
    let what = event.target.map { "збірки \(architecture($0))" } ?? "збірки"
    var why = "на внутрішньому диску лише \(gb) ГБ вільно для \(what)"
    if let waited = event.waitedMs, waited > 0 {
      why += "; вона чекала місця \(duration(waited / 1000))"
    }
    return why
  }

  /// "45 хв", "1 год 20 хв", "менше хвилини".
  public static func duration(_ seconds: Double) -> String {
    let minutes = Int((seconds / 60).rounded())
    if minutes < 1 { return "менше хвилини" }
    if minutes < 60 { return "\(minutes) хв" }
    let hours = minutes / 60
    let rest = minutes % 60
    return rest == 0 ? "\(hours) год" : "\(hours) год \(rest) хв"
  }

  /// What is left, rounded as coarsely as the estimate deserves.
  public static func remaining(_ seconds: Double) -> String {
    if seconds < 5 * 60 { return "менше 5 хв до кінця" }
    let step: Double = seconds < 20 * 60 ? 60 : 5 * 60
    return "≈ \(duration((seconds / step).rounded() * step)) до кінця"
  }

  /// "17:05"; a date only when it is more than a day away, since "≈ о 00:39"
  /// after "≈ 1 год 25 хв до кінця" is clear without one.
  public static func clock(_ date: Date, now: Date = Date()) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "uk_UA")
    formatter.dateFormat = abs(date.timeIntervalSince(now)) < 20 * 3600 ? "HH:mm" : "d MMM, HH:mm"
    return formatter.string(from: date)
  }

  /// "щойно", "2 хв тому", "1 год 5 хв тому".
  public static func ago(_ date: Date, now: Date) -> String {
    let seconds = now.timeIntervalSince(date)
    if seconds < 60 { return "щойно" }
    return "\(duration(seconds)) тому"
  }
}
