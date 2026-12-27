import AppKit
import Foundation
import ServiceManagement

// «Open Soty at Login» on macOS — the launcher's side of the exchange described in
// packages/shared/src/login-item.ts (the Windows twin is
// packaging/windows/SotyAgentHost/LoginItem.cs).
//
// Soty never registered itself to start at login: a person who restarted their Mac came
// back to a Soty that was not running, and scheduled catalogs and launches waited for them
// to open it by hand. SMAppService.mainApp (macOS 13+, the minimum this app supports) puts
// the app itself in System Settings → General → Login Items, where the person can see it
// and turn it off — and where a choice made there is respected: the launcher applies only
// choices made through Soty (the page or this menu), and otherwise just reports what the
// system says.
final class LoginItemController {
  static let preferenceFileName = "login-item.json"
  static let stateFileName = "login-item-state.json"

  private let directory: URL
  private let enabledByDefault: Bool
  private var lastWrittenState: String?
  private(set) var status = "disabled"
  private(set) var detail: String?

  init(directory: URL, enabledByDefault: Bool) {
    self.directory = directory
    self.enabledByDefault = enabledByDefault
  }

  private var preferenceURL: URL { directory.appendingPathComponent(Self.preferenceFileName) }
  private var stateURL: URL { directory.appendingPathComponent(Self.stateFileName) }

  /// At start: a first start writes the channel default and applies it once; after that only
  /// a choice not yet applied is applied, so removing Soty in System Settings stays removed.
  func reconcileAtStart() {
    if let preference = readPreference() {
      if preference.requestId != readAppliedRequestId() { apply(preference) } else { observe(preference.requestId) }
    } else {
      let preference = Preference(enabled: enabledByDefault, requestId: UUID().uuidString, changedBy: "default")
      writePreference(preference)
      apply(preference)
    }
  }

  /// On the launcher's 3-second timer: a choice from the page is applied; otherwise observed.
  func poll() {
    let applied = readAppliedRequestId()
    if let preference = readPreference(), preference.requestId != applied {
      apply(preference)
    } else {
      observe(applied)
    }
  }

  /// The menu's own switch: the same file the page writes, applied at once.
  func setFromMenu(_ enabled: Bool) {
    let preference = Preference(enabled: enabled, requestId: UUID().uuidString, changedBy: "menu")
    writePreference(preference)
    apply(preference)
  }

  func openSystemSettings() {
    SMAppService.openSystemSettingsLoginItems()
  }

  private func apply(_ preference: Preference) {
    var failure: String?
    let service = SMAppService.mainApp
    do {
      if preference.enabled {
        if service.status != .enabled { try service.register() }
      } else if service.status == .enabled || service.status == .requiresApproval {
        try service.unregister()
      }
    } catch {
      failure = "write-failed"
    }
    observe(preference.requestId, failure: failure, wish: preference.enabled)
  }

  private func observe(_ appliedRequestId: String?, failure: String? = nil, wish: Bool? = nil) {
    var status: String
    var detail: String?
    switch SMAppService.mainApp.status {
    case .enabled: status = "enabled"
    case .notRegistered: status = "disabled"
    case .requiresApproval:
      status = "blocked"
      detail = "requires-approval"
    case .notFound:
      status = "error"
      detail = "not-installed"
    @unknown default:
      status = "error"
      detail = "unknown"
    }
    // A refusal that left the system where the person did not want it is said as such; one
    // that still ended in the wished state (a race with System Settings) is not.
    if let failure, let wish, status != (wish ? "enabled" : "disabled") {
      status = "error"
      detail = failure
    }
    self.status = status
    self.detail = detail
    writeState(status: status, detail: detail, appliedRequestId: appliedRequestId)
  }

  // MARK: Files

  private struct Preference {
    let enabled: Bool
    let requestId: String
    let changedBy: String
  }

  private func readObject(_ url: URL) -> [String: Any]? {
    guard let data = try? Data(contentsOf: url),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    return object
  }

  private func readPreference() -> Preference? {
    guard let object = readObject(preferenceURL), object["version"] as? Int == 1,
      let enabled = object["enabled"] as? Bool,
      let requestId = object["requestId"] as? String, !requestId.isEmpty
    else { return nil }
    return Preference(
      enabled: enabled, requestId: requestId, changedBy: object["changedBy"] as? String ?? "web")
  }

  private func readAppliedRequestId() -> String? {
    readObject(stateURL)?["appliedRequestId"] as? String
  }

  private func writePreference(_ preference: Preference) {
    write(
      [
        "version": 1,
        "enabled": preference.enabled,
        "requestId": preference.requestId,
        "changedAt": ISO8601DateFormatter().string(from: Date()),
        "changedBy": preference.changedBy,
      ], to: preferenceURL)
  }

  private func writeState(status: String, detail: String?, appliedRequestId: String?) {
    // Written when something changed, not on every tick.
    let identity = "\(status)|\(detail ?? "")|\(appliedRequestId ?? "")"
    if identity == lastWrittenState, FileManager.default.fileExists(atPath: stateURL.path) { return }
    write(
      [
        "version": 1,
        "status": status,
        "detail": detail.map { $0 as Any } ?? NSNull(),
        "appliedRequestId": appliedRequestId.map { $0 as Any } ?? NSNull(),
        "observedAt": ISO8601DateFormatter().string(from: Date()),
      ], to: stateURL)
    lastWrittenState = identity
  }

  private func write(_ object: [String: Any], to url: URL) {
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let data = try JSONSerialization.data(withJSONObject: object)
      // Atomic: the agent reads these files, and must never see half of one.
      try data.write(to: url, options: [.atomic])
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    } catch {
      // An unwritable support directory leaves the page's switch unconfirmed; Soty still runs.
    }
  }
}

/// Whether macOS opened this app because it is a login item. The open-application event of a
/// login-item launch carries `keyAELaunchedAsLogInItem` in its `keyAEPropData` parameter.
/// Read while that event is current — in applicationWillFinishLaunching.
func launchedAsLoginItem() -> Bool {
  guard let event = NSAppleEventManager.shared().currentAppleEvent,
    event.eventClass == kCoreEventClass, event.eventID == kAEOpenApplication
  else { return false }
  return event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
}
