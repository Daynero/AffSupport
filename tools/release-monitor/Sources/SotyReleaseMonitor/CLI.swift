import AppKit
import ReleaseStatusCore
import SwiftUI

/// Terminal entry points, for checking the monitor against real journals
/// without the menu bar:
///
///   --status [--run DIR] [--at ISO]       the status, as the panel words it
///   --replay DIR [--every SECONDS]        how the panel and the notifications
///                                         would have moved through a past run
///   --render OUT.png [--run DIR] [--at ISO] [--expand] [--light]
///                                         the panel as a picture
///
/// `--roots a:b` overrides where earlier runs (the ETA history) are looked for.
@MainActor
enum CLI {
  static func run(_ arguments: [String]) -> Int32 {
    var options: [String: String] = [:]
    var flags = Set<String>()
    var positional: [String] = []
    var index = 0
    let valued: Set<String> = ["--run", "--at", "--every", "--roots"]
    while index < arguments.count {
      let argument = arguments[index]
      if valued.contains(argument), index + 1 < arguments.count {
        options[argument] = arguments[index + 1]
        index += 2
      } else {
        if argument.hasPrefix("--") { flags.insert(argument) } else { positional.append(argument) }
        index += 1
      }
    }
    let roots = options["--roots"].map { $0.split(separator: ":").map(String.init) } ?? RunLocator.configuredRoots()
    let engine = MonitorEngine(locator: RunLocator(roots: roots))
    let at = options["--at"].flatMap(parseDate)

    if flags.contains("--replay") {
      guard let dir = positional.first else { return usage() }
      return replay(URL(fileURLWithPath: dir), engine: engine, every: Double(options["--every"] ?? "60") ?? 60)
    }
    guard let (status, files) = reading(engine, run: options["--run"], at: at) else {
      print("Релізу немає.")
      return 1
    }
    if flags.contains("--status") {
      print(describe(status, now: at ?? Date()))
      if let detail = status.reasonDetail { print("  Деталі: \(detail.prefix(300))") }
      _ = files
      return 0
    }
    if flags.contains("--render") {
      guard let out = positional.first else { return usage() }
      return render(status, now: at ?? Date(), to: URL(fileURLWithPath: out), expand: flags.contains("--expand"),
        dark: !flags.contains("--light"))
    }
    return usage()
  }

  static func usage() -> Int32 {
    print("usage: SotyReleaseMonitor --status [--run DIR] [--at ISO] | --replay DIR [--every S] | --render OUT.png [--run DIR] [--at ISO] [--expand] [--light]")
    return 2
  }

  static func parseDate(_ text: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: text) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: text)
  }

  /// The run as it stood at `at`, or as it stands now.
  static func reading(_ engine: MonitorEngine, run: String?, at: Date?) -> (ReleaseStatus, RunFiles)? {
    let directory = run.map { URL(fileURLWithPath: $0, isDirectory: true) }
    guard let at else {
      return engine.read(directory: directory).map { ($0.status, $0.files) }
    }
    guard let directory = directory ?? engine.locator.current() else { return nil }
    let reading = engine.read(directory: directory, asOf: at)
    return (reading.status, reading.files)
  }

  static func describe(_ s: ReleaseStatus, now: Date) -> String {
    var lines = ["[\(Wording.clock(now, now: now))] \(s.headline) — \(s.title)"]
    lines.append("  \(s.isFinished ? s.stepTitle : s.stageLine) · \(s.percent)%")
    if let detail = s.detail { lines.append("  \(detail)") }
    if let background = s.background { lines.append("  \(background)") }
    if let reason = s.reason { lines.append("  ! \(reason)") }
    if let rest = s.remainingSeconds, !s.isFinished { lines.append("  \(Wording.remaining(rest))") }
    if !s.isFinished, let mac = Wording.macBusy(s.macBusy) { lines.append("  \(mac)") }
    if let q = s.qualification { lines.append("  \(q.isAlarm ? "! " : "")\(Wording.qualification(q))") }
    return lines.joined(separator: "\n")
  }

  /// Walks a finished (or running) run minute by minute and prints each change
  /// of what the owner would see, and each notification they would have got.
  static func replay(_ directory: URL, engine: MonitorEngine, every: TimeInterval) -> Int32 {
    let full = RunFileReader.read(directory)
    guard let first = full.events.first?.timestamp, let last = full.events.last?.timestamp else {
      print("Журнал порожній: \(directory.path)")
      return 1
    }
    let model = engine.history(except: directory)
    var seen = Set<String>()
    var previous = ""
    var moment = first
    let end = last.addingTimeInterval(every * 2)
    while moment <= end {
      let files = full.asOf(moment)
      let status = StatusDeriver.derive(files, model: model, now: moment)
      let summary = "\(status.headline) | \(status.stageLine) | \(status.detail ?? "") | \(status.reason ?? "")"
      if summary != previous {
        print(describe(status, now: moment))
        previous = summary
      }
      for notice in Notices.due(Notices.facts(status, events: files.events, now: moment), seen: &seen, now: moment) {
        print("  🔔 \(notice.title) — \(notice.body)")
      }
      moment = moment.addingTimeInterval(every)
    }
    return 0
  }

  static func render(_ status: ReleaseStatus, now: Date, to url: URL, expand: Bool, dark: Bool) -> Int32 {
    let view = PanelView(
      status: status, now: now, interactive: false, showSteps: expand)
      .background(Color(nsColor: dark ? NSColor(white: 0.13, alpha: 1) : NSColor(white: 0.97, alpha: 1)))
      .environment(\.colorScheme, dark ? .dark : .light)
    let renderer = ImageRenderer(content: view)
    renderer.scale = 2
    guard let image = renderer.cgImage else {
      print("Не вдалося намалювати панель.")
      return 1
    }
    let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    do {
      try png?.write(to: url)
    } catch {
      print("Не вдалося записати \(url.path): \(error)")
      return 1
    }
    print(url.path)
    return 0
  }
}
