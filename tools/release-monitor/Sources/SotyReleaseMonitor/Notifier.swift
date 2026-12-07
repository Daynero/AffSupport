import Foundation
import ReleaseStatusCore
import UserNotifications

/// Shows each notice once, ever: the keys shown are kept in user defaults so a
/// relaunch or a login does not repeat them.
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
  static let shared = Notifier()

  private let defaults = UserDefaults.standard
  private let seenKey = "shownNotices"
  private var seen: Set<String> = []
  private var authorized = false

  /// `SOTY_RELEASE_MONITOR_QUIET=1`: no notifications and nothing remembered,
  /// for a demonstration on made-up journals.
  private let quiet = ProcessInfo.processInfo.environment["SOTY_RELEASE_MONITOR_QUIET"] == "1"

  func start() {
    guard !quiet else { return }
    seen = Set(defaults.stringArray(forKey: seenKey) ?? [])
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
      DispatchQueue.main.async { self.authorized = granted }
    }
  }

  /// Posts a notice now, outside the once-per-fact bookkeeping.
  func postNow(_ notice: Notice) { if !quiet { post(notice) } }

  func consider(_ facts: [Notice], now: Date) {
    guard !quiet else { return }
    let due = Notices.due(facts, seen: &seen, now: now)
    defaults.set(Array(seen.sorted().suffix(2000)), forKey: seenKey)
    for notice in due { post(notice) }
  }

  private func post(_ notice: Notice) {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.sound =
      [":attention:", ":stalled:", ":overrun:", ":verdict:"].contains { notice.key.contains($0) } ? .default : nil
    let request = UNNotificationRequest(identifier: notice.key, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request)
  }

  // An accessory app counts as frontmost while its panel is open; show the banner anyway.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound, .list])
  }
}
