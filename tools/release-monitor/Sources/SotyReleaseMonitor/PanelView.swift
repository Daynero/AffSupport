import AppKit
import ReleaseStatusCore
import SwiftUI

/// The menu-bar item: a symbol for the state and, while it runs, the percentage.
struct MenuLabel: View {
  let status: ReleaseStatus?

  var body: some View {
    HStack(spacing: 3) {
      Image(systemName: Look.symbol(status))
      if let status, [.running, .waiting].contains(status.phase) {
        Text("\(status.percent)%").monospacedDigit()
      }
    }
  }
}

enum Look {
  static func symbol(_ status: ReleaseStatus?) -> String {
    switch status?.phase {
    case nil: return "shippingbox"
    case .running?: return "arrow.triangle.2.circlepath"
    case .waiting?: return "hourglass"
    case .repairing?: return "wrench.and.screwdriver"
    case .attention?: return "exclamationmark.triangle.fill"
    case .stalled?: return "pause.circle"
    case .completed?: return "checkmark.circle"
    case .cancelled?: return "xmark.circle"
    }
  }

  static func tint(_ phase: ReleaseStatus.Phase) -> Color {
    switch phase {
    case .running: return .accentColor
    case .waiting: return .secondary
    case .repairing, .stalled: return .orange
    case .attention: return .red
    case .completed: return .green
    case .cancelled: return .secondary
    }
  }
}

/// The window behind the menu-bar item: a few short lines, nothing to read
/// twice. Longer words (why, what to do, the odds) sit in tooltips.
/// Everything is drawn with plain shapes, so the same view renders to a PNG
/// (`--render`) exactly as it looks on screen.
struct PanelView: View {
  let status: ReleaseStatus?
  let now: Date
  let interactive: Bool
  var channel: Advisory? = nil
  @State var showSteps = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let status {
        content(status)
      } else {
        header(dot: .secondary, title: "Релізу немає", advisories: channel.map { [$0] } ?? [])
      }
    }
    .padding(14)
    .frame(width: 300, alignment: .leading)
  }

  @ViewBuilder
  private func content(_ s: ReleaseStatus) -> some View {
    let notes = (channel.map { [$0] } ?? []) + (s.isFinished ? [] : s.advisories.filter { $0.code != channel?.code })
    header(dot: Look.tint(s.phase), title: "\(s.version ?? "Реліз") → \(s.targetLabel)", advisories: notes)

    if let pill = pill(s) {
      Text(pill.text)
        .font(.callout.weight(.semibold))
        .lineLimit(1)
        .truncationMode(.tail)
        .foregroundStyle(pill.tint)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 7).fill(pill.tint.opacity(0.18)))
        .help(pill.help)
    }

    VStack(alignment: .leading, spacing: 5) {
      HStack {
        Text(s.phase == .completed ? "Усі \(s.stepCount) етапів пройдено" : s.stepTitle).lineLimit(1)
        Spacer()
        if s.phase != .completed {
          Text("\(s.stepNumber)/\(s.stepCount)").monospacedDigit().foregroundStyle(.secondary)
        }
      }
      .font(.subheadline.weight(.medium))
      .help(s.detail ?? s.stageLine)
      ProgressBar(fraction: Double(s.percent) / 100, tint: Look.tint(s.phase), height: 5)
      Text(timeLine(s)).font(.caption).foregroundStyle(.secondary)
        .help(finishHelp(s))
    }

    // Only when the Mac is, or is about to be, busy: "all in the cloud" needs no line.
    if [.running, .waiting].contains(s.phase), let line = Wording.macBusy(s.macBusy) {
      Label(line, systemImage: "laptopcomputer").font(.caption).foregroundStyle(.secondary)
    }

    if let q = s.qualification {
      Label(Wording.qualification(q), systemImage: "checkmark.shield").font(.caption).lineLimit(1)
        .foregroundStyle(q.isAlarm ? Color.red : q.outcome == .needsPackages ? Color.orange : Color.secondary)
        .help(Wording.qualificationDetail(q))
    }

    if showSteps {
      VStack(alignment: .leading, spacing: 2) {
        ForEach(Array(s.steps.enumerated()), id: \.offset) { index, step in
          HStack(spacing: 6) {
            Image(systemName: stepSymbol(step.state)).foregroundStyle(stepTint(step.state)).frame(width: 12)
            Text("\(index + 1). \(step.title)")
              .foregroundStyle(step.state == .pending ? .secondary : .primary)
          }
          .font(.caption2)
        }
      }
    }
  }

  private func header(dot: Color, title: String, advisories: [Advisory]) -> some View {
    HStack(spacing: 7) {
      Circle().fill(dot).frame(width: 8, height: 8)
      Text(title).font(.headline)
      Spacer()
      if !advisories.isEmpty {
        Image(systemName: "exclamationmark.triangle.fill")
          .foregroundStyle(.yellow)
          .help(advisories.map { [$0.reason, $0.action].compactMap { $0 }.joined(separator: " ") }.joined(separator: "\n"))
      }
      if interactive { menu }
    }
  }

  private var menu: some View {
    Menu {
      if status != nil {
        Button(showSteps ? "Сховати етапи" : "Усі етапи") { showSteps.toggle() }
        Button("Відкрити теку запуску") { if let s = status { NSWorkspace.shared.open(s.directory) } }
        Divider()
      }
      Button("Вийти") { NSApp.terminate(nil) }
    } label: {
      Image(systemName: "ellipsis.circle").foregroundStyle(.secondary)
    }
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
  }

  /// The one line that answers "can I leave / does it need me".
  private func pill(_ s: ReleaseStatus) -> (text: String, tint: Color, help: String)? {
    let full = [s.reason, s.action].compactMap { $0 }.joined(separator: " ")
    switch s.phase {
    case .attention:
      let lead = s.verdictSaysStay ? "Не йди" : "Потрібна увага"
      let help = [full, s.reasonDetail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
      return ("\(lead) · \(Wording.clause(s.reason))", .red, help)
    case .stalled:
      return ("Схоже, завис · \(Wording.clause(s.reason))", .orange, full)
    case .repairing:
      return ("Збій · агент виправляє", .orange, full)
    case .completed:
      return (s.finishedAt.map { "Готово · \(Wording.clock($0, now: now))" } ?? "Готово", .green, "")
    case .cancelled:
      return ("Скасовано", .secondary, "")
    case .running, .waiting:
      switch s.verdict {
      case .go(_, let odds)?:
        let finish = s.remainingSeconds.map { Wording.clock(now.addingTimeInterval($0), now: now) }
        return ("Можна йти" + (finish.map { " · готово ≈ \($0)" } ?? ""), .green, Wording.go(finish: finish, odds: odds))
      case .stay(let action, let reason, _)?:
        return ("Не йди · \(Wording.clause(reason ?? action))", .red, [reason, action].compactMap { $0 }.joined(separator: " "))
      case .pending(let seconds)?:
        let when = seconds.map { "Вердикт ≈ \(Wording.clock(now.addingTimeInterval($0), now: now))" } ?? "Вердикт згодом"
        return (when, .secondary, "Після перевірки Windows скажу, чи можна лишити реліз без тебе.")
      case nil:
        return s.phase == .waiting ? ("Чекає, поки Mac звільниться", .secondary, s.detail ?? "") : nil
      }
    }
  }

  private func timeLine(_ s: ReleaseStatus) -> String {
    switch s.phase {
    case .completed, .cancelled:
      guard let start = s.startedAt, let end = s.finishedAt else { return "" }
      return "Тривало \(Wording.duration(end.timeIntervalSince(start)))"
    case .attention, .stalled:
      return s.remainingSeconds.map { "Після виправлення ≈ \(Wording.duration($0))" } ?? ""
    default:
      return s.remainingSeconds.map { $0 < 5 * 60 ? "Менше 5 хв" : "≈ \(Wording.duration($0))" } ?? ""
    }
  }

  private func finishHelp(_ s: ReleaseStatus) -> String {
    guard let rest = s.remainingSeconds, !s.isFinished else { return "" }
    var help = "Готово ≈ о \(Wording.clock(now.addingTimeInterval(rest), now: now)) · \(s.percent) % очікуваного часу"
    if let started = s.startedAt { help += "\nПочато о \(Wording.clock(started, now: now))" }
    return help
  }

  private func stepSymbol(_ state: ReleaseStatus.StepState) -> String {
    switch state {
    case .done: return "checkmark.circle.fill"
    case .running: return "circle.dotted"
    case .failed: return "exclamationmark.circle.fill"
    case .pending: return "circle"
    }
  }

  private func stepTint(_ state: ReleaseStatus.StepState) -> Color {
    switch state {
    case .done: return .green
    case .running: return .accentColor
    case .failed: return .red
    case .pending: return .secondary
    }
  }
}

struct ProgressBar: View {
  let fraction: Double
  let tint: Color
  var height: CGFloat = 8

  var body: some View {
    GeometryReader { geometry in
      ZStack(alignment: .leading) {
        Capsule().fill(Color.secondary.opacity(0.25))
        Capsule().fill(tint).frame(width: max(height, geometry.size.width * min(1, max(0, fraction))))
      }
    }
    .frame(height: height)
  }
}
