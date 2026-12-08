import Foundation

/// The auto-update qualification (Voldemort, relspeed/qualify): a separate
/// process the runner starts beside the release, and again after `publish`.
/// The release does not wait for it, and it often outlives the release.
/// Its `<root>/state.json` (schemaVersion 1) is written atomically by that
/// process; the monitor only reads it.
public struct QualificationState: Equatable {
  public enum PhaseStatus: String, Equatable { case pending, running, done, failed }

  public struct Phase: Equatable {
    public let id: String
    public let status: PhaseStatus
    /// Why a pending phase cannot start yet ("чекаю порт 43140").
    public let waiting: String?
    public let startedAt: Date?
    public let endedAt: Date?
    public let expectedSeconds: Double
    public let error: String?
  }

  public struct Result: Equatable {
    /// 0 recorded, 2 waits for the release's packages, 1 a phase failed (a
    /// rerun continues), 3 the record was refused (a person reads it), 143 stopped.
    public let exitCode: Int
    public let at: Date?
    public let reason: String?
  }

  public let updatedAt: Date
  public let phases: [Phase]
  public let result: Result?

  /// The phases in the order the qualification runs them. JSON objects carry
  /// no order once parsed; unknown phases follow, by name.
  public static let order = ["open", "build", "finish", "upload", "hosted", "local", "sweep", "trust", "record", "cleanup"]

  /// No pulse for this long while no result is written: the process died.
  public static let stale: TimeInterval = 120

  public init(updatedAt: Date, phases: [Phase], result: Result?) {
    self.updatedAt = updatedAt
    self.phases = phases
    self.result = result
  }

  public static func parse(_ data: Data) -> QualificationState? {
    guard
      let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      (raw["schemaVersion"] as? NSNumber)?.intValue == 1,
      let updatedAt = ISODate.parse(raw["updatedAt"]),
      let phasesRaw = raw["phases"] as? [String: Any]
    else { return nil }
    let ids = order.filter { phasesRaw[$0] != nil } + phasesRaw.keys.filter { !order.contains($0) }.sorted()
    let phases = ids.compactMap { id -> Phase? in
      guard let p = phasesRaw[id] as? [String: Any] else { return nil }
      return Phase(
        id: id,
        status: (p["status"] as? String).flatMap(PhaseStatus.init(rawValue:)) ?? .pending,
        waiting: p["waiting"] as? String,
        startedAt: ISODate.parse(p["startedAt"]),
        endedAt: ISODate.parse(p["endedAt"]),
        expectedSeconds: (p["expectedSeconds"] as? NSNumber)?.doubleValue ?? 300,
        error: p["error"] as? String)
    }
    let result = (raw["result"] as? [String: Any]).flatMap { r -> Result? in
      guard let code = (r["exitCode"] as? NSNumber)?.intValue else { return nil }
      return Result(exitCode: code, at: ISODate.parse(r["at"]), reason: r["reason"] as? String)
    }
    return QualificationState(updatedAt: updatedAt, phases: phases, result: result)
  }

  public static func read(_ url: URL) -> QualificationState? {
    (try? Data(contentsOf: url)).flatMap(parse)
  }
}

/// What the owner sees of the qualification: one line under the release.
public struct Qualification: Equatable {
  public enum Outcome: Equatable {
    case running
    /// Nothing runs; a phase waits for something outside ("чекаю порт 43140").
    case waiting(String)
    /// No pulse for two minutes and no result: the process died.
    case stopped
    /// 0: the record is written, promote may go.
    case recorded
    /// 0 from a partial run (`--only=…`): the phases asked for are done, no record.
    case partial
    /// 2: waits for the release's packages; the second run does it.
    case needsPackages
    /// 1: a phase failed; running it again continues from there.
    case failed
    /// 3: the record was refused; a person has to read why.
    case rejected
    /// 143: stopped by a signal.
    case interrupted
  }

  /// "initial" or "packages" (the run after `publish`), when the runner says.
  public var run: String?
  public var outcome: Outcome
  public var phaseNumber: Int
  public var phaseCount: Int
  public var phaseId: String
  /// Left if nothing goes wrong; only while it runs.
  public var remainingSeconds: Double?
  public var reason: String?
  /// When it ended (the result) or last spoke (a dead process).
  public var endedAt: Date?

  public var isActive: Bool {
    switch outcome {
    case .running, .waiting: return true
    default: return false
    }
  }

  /// Red: the owner has to look. Yellow: worth knowing, nothing broke.
  public var isAlarm: Bool { outcome == .rejected || outcome == .failed || outcome == .stopped }

  public static func from(_ state: QualificationState, run: String?, now: Date) -> Qualification {
    let phases = state.phases
    let current =
      phases.firstIndex { $0.status == .running || $0.status == .failed }
      ?? phases.firstIndex { $0.status == .pending } ?? max(0, phases.count - 1)
    var q = Qualification(
      run: run, outcome: .running, phaseNumber: phases.isEmpty ? 0 : current + 1, phaseCount: phases.count,
      phaseId: phases.isEmpty ? "" : phases[current].id)
    if let result = state.result {
      q.endedAt = result.at ?? state.updatedAt
      q.reason = result.reason
      switch result.exitCode {
      case 0: q.outcome = phases.first { $0.id == "record" }?.status == .done ? .recorded : .partial
      case 2: q.outcome = .needsPackages
      case 3: q.outcome = .rejected
      case 130, 143: q.outcome = .interrupted
      default: q.outcome = .failed
      }
      if q.outcome == .failed, let failed = phases.firstIndex(where: { $0.status == .failed }) {
        q.phaseNumber = failed + 1
        q.phaseId = phases[failed].id
        q.reason = q.reason ?? phases[failed].error
      }
      return q
    }
    if now.timeIntervalSince(state.updatedAt) > QualificationState.stale {
      q.outcome = .stopped
      q.endedAt = state.updatedAt
      return q
    }
    if !phases.contains(where: { $0.status == .running }),
      let waiting = phases.first(where: { $0.status == .pending && $0.waiting != nil })?.waiting
    {
      q.outcome = .waiting(waiting)
    }
    var left = 0.0
    for phase in phases {
      switch phase.status {
      case .pending: left += phase.expectedSeconds
      case .running:
        let gone = phase.startedAt.map { now.timeIntervalSince($0) } ?? 0
        left += max(phase.expectedSeconds - gone, 60)
      case .done, .failed: break
      }
    }
    q.remainingSeconds = left
    return q
  }
}

extension Wording {
  /// Short for the card, long for the tooltip (Voldemort's words).
  static let qualificationPhases: [String: (short: String, long: String)] = [
    "open": ("підготовка", "підготовка: чернетка для фікстур на GitHub"),
    "build": ("збірка фікстур", "збірка фікстур на GitHub (5 збірок)"),
    "finish": ("підпис фікстур", "підпис і нотаризація фікстур на Mac"),
    "upload": ("вивантаження", "вивантаження готових фікстур"),
    "hosted": ("сценарії GitHub", "сценарії на GitHub (27 запусків і Intel)"),
    "local": ("сценарії на Mac", "сценарії на цьому Mac"),
    "sweep": ("добір сценаріїв", "добір сценаріїв: на Mac перезапускається те, що не дало доказу"),
    "trust": ("перевірка підпису", "перевірка підпису пакетів релізу"),
    "record": ("запис", "запис результату перевірки"),
    "cleanup": ("видалення чернетки", "видалення чернетки з GitHub")
  ]

  /// `qualification_skipped.reason`, for the owner.
  public static func skipReason(_ reason: String?) -> String {
    switch reason {
    case "remote-disallowed": return "запуск на GitHub не дозволено"
    case "no-command": return "немає команди перевірки"
    case "could-not-start": return "процес не запустився"
    default: return reason ?? "причину не сказано"
    }
  }

  public static func qualificationPhase(_ id: String, long: Bool = false) -> String {
    qualificationPhases[id].map { long ? $0.long : $0.short } ?? id
  }

  /// One line, short enough for the card: "Кваліфікація оновлення · 6/10 · ≈ 50 хв".
  public static func qualification(_ q: Qualification) -> String {
    switch q.outcome {
    case .running:
      let left = q.remainingSeconds.map { " · ≈ \(duration(($0 / 300).rounded(.up) * 300))" } ?? ""
      return "Перевірка автооновлення · \(q.phaseNumber)/\(q.phaseCount)\(left)"
    case .waiting(let why): return "Перевірка автооновлення чекає: \(clause(why, characters: 12))"
    default: return qualificationEnd(q.outcome)
    }
  }

  /// How it ended, in the owner's words: the card's line and the notice's title.
  public static func qualificationEnd(_ outcome: Qualification.Outcome) -> String {
    switch outcome {
    case .recorded: return "Автооновлення перевірено — можна на всіх"
    case .partial: return "Частину перевірки автооновлення пройдено"
    case .needsPackages: return "Перевірка автооновлення чекає збірок"
    case .failed: return "Перевірка автооновлення збилась"
    case .rejected: return "Автооновлення не пройшло перевірку"
    case .stopped: return "Перевірка автооновлення зупинилась"
    case .interrupted: return "Перевірку автооновлення зупинено"
    case .running, .waiting: return "Перевірка автооновлення"
    }
  }

  /// The longer word for a tooltip: the phase, and the process's own reason.
  public static func qualificationDetail(_ q: Qualification) -> String {
    var parts = ["Крок \(q.phaseNumber) з \(q.phaseCount): \(qualificationPhase(q.phaseId, long: true))."]
    let blocked = "Без неї реліз не можна випустити на всіх."
    switch q.outcome {
    case .running: parts.append("Реліз її не чекає.")
    case .waiting(let why): parts.append("Чекає: \(why). Реліз її не чекає.")
    case .failed: parts.append("Якщо запустити її знову, вона продовжить з цього кроку. \(blocked)")
    case .rejected: parts.append("Повтор не допоможе: причину має прочитати людина. \(blocked)")
    case .needsPackages: parts.append("Решту зробить друга перевірка, коли збірки буде опубліковано.")
    case .partial: parts.append("Пройдено лише задані кроки, повної перевірки немає. \(blocked)")
    case .stopped: parts.append("Процес перевірки зник: понад 2 хв від нього немає звістки. \(blocked)")
    case .interrupted: parts.append(blocked)
    case .recorded: break
    }
    if let reason = q.reason { parts.append(reason) }
    return parts.joined(separator: " ")
  }
}
