import AppKit
import CoreGraphics
import ReleaseStatusCore
import SwiftUI

struct MonitorApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var model = MonitorModel()

  var body: some Scene {
    MenuBarExtra {
      PanelView(
        status: model.status, now: model.now, interactive: true, channel: model.channel)
    } label: {
      MenuLabel(status: model.status)
    }
    .menuBarExtraStyle(.window)
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    // A menu-bar app: no Dock icon, no main window (LSUIElement says the same).
    NSApp.setActivationPolicy(.accessory)
    // Dark by default, as the owner asked: the panel is a glance, not a page.
    NSApp.appearance = NSAppearance(named: .darkAqua)
    Notifier.shared.start()
  }
}

/// Polls the run directory. Reading is cheap (a few small files); the history
/// of earlier runs is parsed again only when a journal changed.
final class MonitorModel: ObservableObject {
  @Published private(set) var status: ReleaseStatus?
  @Published private(set) var now = Date()
  /// The hourly channel check's note, while production needs attention.
  @Published private(set) var channel: Advisory?
  private let channelCheck = ChannelCheck()

  private let engine = MonitorEngine(locator: RunLocator(roots: RunLocator.configuredRoots()))
  private let queue = DispatchQueue(label: "release-monitor.read", qos: .utility)
  private var timer: Timer?
  /// When the owner's input went quiet, if it has been quiet long enough to
  /// count as away; cleared, with a one-line summary, when they are back.
  private var awaySince: Date?
  static let awayAfter: TimeInterval = 60 * 60

  static let interval: TimeInterval = 5

  init() {
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: Self.interval, repeats: true) { [weak self] _ in self?.refresh() }
  }

  /// Seconds since the last keyboard or mouse input in this login session.
  private static func idleSeconds() -> TimeInterval {
    CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
  }

  private func noticeReturn(_ reading: MonitorEngine.Reading?, now: Date) {
    let idle = Self.idleSeconds()
    if idle >= Self.awayAfter {
      if awaySince == nil { awaySince = now.addingTimeInterval(-idle) }
      return
    }
    guard let since = awaySince else { return }
    awaySince = nil
    // Only a run that moved while they were away is news.
    guard let reading, (reading.status.lastSignalAt ?? .distantPast) > since,
      let summary = Notices.awaySummary(reading.status, events: reading.files.events, now: now)
    else { return }
    Notifier.shared.postNow(summary)
  }

  func refresh() {
    queue.async { [weak self] in
      guard let self else { return }
      let now = Date()
      let reading = self.engine.read(now: now)
      DispatchQueue.main.async {
        self.now = now
        if self.status != reading?.status { self.status = reading?.status }
        if let reading {
          Notifier.shared.consider(Notices.facts(reading.status, events: reading.files.events, now: now), now: now)
        }
        self.noticeReturn(reading, now: now)
        self.channelCheck.checkIfDue(runDirectory: reading?.status.directory, now: now) { ran, note in
          guard ran else { return }
          self.channel = note
          if let note {
            Notifier.shared.consider(
              [Notice(key: "channel:\(note.reason)", title: "Канал релізів: зверни увагу",
                body: [note.reason, note.action].compactMap { $0 }.joined(separator: " "), at: Date())],
              now: Date())
          }
        }
      }
    }
  }
}
