import Foundation

/// A system notification the monitor would show.
public struct Notice: Equatable {
  /// Stable per fact: the app shows each key once and remembers it across launches.
  public let key: String
  public let title: String
  public let body: String
  /// When the fact became true. Facts older than `Notices.freshness` when the
  /// monitor first sees them are remembered silently: nobody wants the whole
  /// story of a run replayed as a stack of banners after a login.
  public let at: Date

  /// The ones the owner must not miss: the verdict, a stop, a stall, a
  /// step running long, the end. They get a sound, and a fallback when
  /// notifications are off.
  public var isLoud: Bool {
    [":verdict:", ":attention:", ":stalled:", ":overrun:", ":qualification:alarm:"].contains { key.contains($0) }
      || key.hasSuffix(":done")
  }

  public init(key: String, title: String, body: String, at: Date) {
    self.key = key
    self.title = title
    self.body = body
    self.at = at
  }
}

public enum Notices {
  public static let freshness: TimeInterval = 20 * 60

  /// Every notice-worthy fact `status` holds. The caller shows those it has
  /// not shown before; the same status always yields the same keys.
  public static func facts(_ status: ReleaseStatus, events: [JournalEvent], now: Date) -> [Notice] {
    let run = status.runId
    let version = status.version.map { " \($0)" } ?? ""
    var notices: [Notice] = []

    if let started = status.startedAt {
      let eta = status.remainingSeconds.map { Wording.remaining($0) } ?? ""
      notices.append(Notice(key: "\(run):start", title: "Реліз\(version) почався",
        body: eta.isEmpty ? "Стежу за ним." : "\(eta.prefix(1).uppercased())\(eta.dropFirst()).", at: started))
    }

    let completedAt = Dictionary(
      events.filter { $0.type == "step_completed" }.compactMap { e in e.stepId.map { ($0, e.timestamp) } },
      uniquingKeysWith: { _, last in last })
    for step in status.steps where step.state == .done {
      guard let milestone = StepCatalog.info(step.id).milestone, let at = completedAt[step.id] else { continue }
      var body = "Далі: \(status.stepTitle.lowercasedFirst)."
      if let remaining = status.remainingSeconds { body += " \(Wording.remaining(remaining).capitalizedFirst)." }
      notices.append(Notice(key: "\(run):milestone:\(step.id)", title: milestone, body: body, at: at))
    }

    switch status.verdict {
    case .go(let at, let odds)?:
      let finish = status.isFinished ? nil : status.remainingSeconds.map { Wording.clock(now.addingTimeInterval($0), now: now) }
      let body = Wording.go(finish: finish, odds: odds)
      notices.append(Notice(key: "\(run):verdict:go", title: "Можна йти: реліз\(version) далі сам", body: body, at: at))
    case .stay(let action, let reason, let at)?:
      notices.append(Notice(key: "\(run):verdict:stay:\(Int(at.timeIntervalSince1970))", title: "Не йди: реліз чекає на тебе",
        body: [action, reason].compactMap { $0 }.joined(separator: " "), at: at))
    default:
      break
    }

    if !status.isFinished, let first = status.startedAt {
      for advisory in status.advisories {
        notices.append(Notice(key: "\(run):advisory:\(advisory.code)", title: "Реліз іде, але зверни увагу",
          body: [advisory.reason, advisory.action].compactMap { $0 }.joined(separator: " "), at: max(first, now)))
      }
    }

    // The first run usually ends waiting for the packages, or is stopped by
    // the second: that is the plan, not news. Its alarms are news.
    if let q = status.qualification, !q.isActive, q.isAlarm || q.run != "initial" {
      let kind = q.isAlarm ? "alarm" : "end"
      let title: String
      switch q.outcome {
      case .recorded: title = "Кваліфікацію оновлення записано"
      case .needsPackages: title = "Кваліфікація чекає пакети релізу"
      case .partial: title = "Кваліфікація: задані фази пройдено"
      case .rejected: title = "Кваліфікацію оновлення відхилено"
      case .stopped: title = "Кваліфікація оновлення зупинилась"
      case .interrupted: title = "Кваліфікацію оновлення зупинено"
      default: title = "Кваліфікація оновлення не вдалась"
      }
      let when = Int(q.endedAt?.timeIntervalSince1970 ?? 0)
      notices.append(Notice(key: "\(run):qualification:\(kind):\(q.run ?? "-"):\(when)", title: title,
        body: Wording.qualificationDetail(q), at: q.endedAt ?? now))
    }

    switch status.phase {
    case .completed:
      var took = ""
      if let start = status.startedAt, let end = status.finishedAt {
        took = " Тривало \(Wording.duration(end.timeIntervalSince(start)))."
      }
      notices.append(Notice(key: "\(run):done", title: "Реліз\(version) готовий на \(status.targetLabel)",
        body: "Усі етапи пройдено.\(took)", at: status.finishedAt ?? now))
    case .cancelled:
      notices.append(Notice(key: "\(run):cancelled", title: "Реліз\(version) скасовано", body: "Його зупинили вручну.", at: status.finishedAt ?? now))
    case .attention:
      notices.append(Notice(key: "\(run):attention:\(status.failureSequence ?? 0)", title: "Реліз чекає на тебе",
        body: status.reason ?? "Етап не вдався.", at: now))
    case .repairing:
      notices.append(Notice(key: "\(run):repairing:\(status.failureSequence ?? 0)", title: "Збій у релізі — агент уже виправляє",
        body: status.reason ?? "", at: now))
    case .stalled:
      let since = Int(status.lastSignalAt?.timeIntervalSince1970 ?? 0)
      notices.append(Notice(key: "\(run):stalled:\(since)", title: "Схоже, реліз завис",
        body: status.reason ?? "", at: now))
    case .running, .waiting:
      if let resumed = status.resumedSequence, let at = events.first(where: { $0.sequence == resumed })?.timestamp {
        notices.append(Notice(key: "\(run):resumed:\(resumed)", title: "Реліз продовжився",
          body: "\(status.stageLine).", at: at))
      }
      if status.overrun {
        notices.append(Notice(key: "\(run):overrun:\(status.stepNumber)", title: "Етап триває довше звичного",
          body: status.detail ?? status.stageLine, at: now))
      }
    }
    return notices
  }

  /// One line for the owner coming back to the Mac after a while away — in
  /// the morning after a release left overnight. Nil when there is nothing
  /// to tell (no run, or a run that had not got going).
  public static func awaySummary(_ status: ReleaseStatus, events: [JournalEvent], now: Date) -> Notice? {
    let version = status.version.map { " \($0)" } ?? ""
    let body: String
    switch status.phase {
    case .completed:
      let when = status.finishedAt.map { " о \(Wording.clock($0, now: now))" } ?? ""
      let clean = status.hadFailures ? ", збої виправлено по ходу" : ", без збоїв"
      body = "Реліз\(version) готовий на \(status.targetLabel)\(when)\(clean)."
    case .attention, .stalled:
      let at = events.first { $0.sequence == status.failureSequence }?.timestamp ?? status.lastSignalAt
      let when = at.map { " о \(Wording.clock($0, now: now))" } ?? ""
      body = "Реліз\(version) зупинився\(when): \(status.reason?.lowercasedFirst ?? "потрібна твоя увага.")"
    case .repairing:
      body = "Реліз\(version) мав збій, агент виправляє: \(status.reason ?? "")"
    case .running, .waiting:
      let rest = status.remainingSeconds.map { ", \(Wording.remaining($0))" } ?? ""
      body = "Реліз\(version) ще йде: етап \(status.stepNumber) з \(status.stepCount)\(rest)."
    case .cancelled:
      body = "Реліз\(version) скасовано."
    }
    return Notice(key: "\(status.runId):away:\(Int(now.timeIntervalSince1970))", title: "Поки тебе не було", body: body, at: now)
  }

  /// The notices to show now, given the keys shown before; updates `seen`.
  public static func due(_ facts: [Notice], seen: inout Set<String>, now: Date) -> [Notice] {
    var due: [Notice] = []
    for notice in facts where !seen.contains(notice.key) {
      seen.insert(notice.key)
      if now.timeIntervalSince(notice.at) <= freshness { due.append(notice) }
    }
    return due
  }
}

public extension String {
  var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
  var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

