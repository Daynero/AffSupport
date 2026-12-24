import AppKit
import CoreServices
import FileProvider
import IOKit.ps
import UniformTypeIdentifiers
import UserNotifications
import os

/// `FolderMac` over the system itself. No test can run it without a signed extension, so it decides nothing.
final class FolderSystem: NSObject, FolderMac {
  /// The system may take long, and not for ever: everything else waits behind it.
  static let patience: TimeInterval = 30
  /// For one file to come down.
  static let longest: TimeInterval = 3600

  var pressed: (MacNotice.Click) -> Void = { _ in }
  private let lock = NSLock()
  private var progress: [String: Progress] = [:]
  private var awake: NSObjectProtocol?
  private var categories: [String: UNNotificationCategory] = [:]

  // Folders --------------------------------------------------------------------------------------

  private static func domain(_ id: String, name: String = "Soty") -> NSFileProviderDomain {
    NSFileProviderDomain(identifier: .init(id), displayName: name)
  }
  private func manager(_ domain: String) throws -> NSFileProviderManager {
    guard let manager = NSFileProviderManager(for: Self.domain(domain)) else {
      throw NSFileProviderError(.providerNotFound)
    }
    return manager
  }

  func domains() async throws -> [MacDomain] {
    try await NSFileProviderManager.domains().map { MacDomain(id: $0.identifier.rawValue, isEnabled: $0.userEnabled) }
  }
  func add(_ domain: String, name: String) async throws {
    do {
      try await NSFileProviderManager.add(Self.domain(domain, name: name))
    } catch let error as NSError where error.domain == NSFileProviderErrorDomain && [-2001, -2014].contains(error.code) {
      throw MacEarly()
    }
  }
  func remove(_ domain: String, keepsAll: Bool) async throws -> URL? {
    lock.withLock { progress[domain] = nil }
    return try await NSFileProviderManager.remove(
      Self.domain(domain), mode: keepsAll ? .preserveDownloadedUserData : .preserveDirtyUserData)
  }
  func signal(_ domain: String) async { try? await manager(domain).signalEnumerator(for: .workingSet) }
  func resolved(_ domain: String, _ trouble: MacTrouble) async {
    let code: NSFileProviderError.Code
    switch trouble {
    case .signIn: code = .notAuthenticated
    case .held: code = .cannotSynchronize
    case .room: code = .insufficientQuota
    }
    try? await manager(domain).signalErrorResolved(NSFileProviderError(code))
  }
  func offerAgain(_ domain: String) async throws { try await manager(domain).reimportItems(below: .rootContainer) }
  func handOver(_ domain: String, _ item: String) async throws -> Bool {
    do {
      try await manager(domain).requestModification(of: .contents, forItemWithIdentifier: .init(item))
      return true
    } catch CocoaError.ubiquitousFileUnavailable { return false }
  }

  // Files ----------------------------------------------------------------------------------------

  func unsent(_ domain: String) async throws -> [MacFile] {
    try await Listing.of(manager(domain).enumeratorForPendingItems()).map(Self.file)
  }
  func sent(_ domain: String) -> Double? {
    guard let manager = try? manager(domain) else { return nil }
    let progress = lock.withLock { () -> Progress in
      let known = self.progress[domain] ?? manager.globalProgress(for: .uploading)
      self.progress[domain] = known
      return known
    }
    return progress.isIndeterminate || progress.totalUnitCount <= 0 ? nil : progress.fractionCompleted
  }
  func onDisk(_ domain: String) async throws -> [MacFile] {
    do {
      let all = try await Listing.of(manager(domain).enumeratorForMaterializedItems()).map(Self.file)
      let files = all.filter { !$0.isFolder }
      // Numbers only: no names and no addresses.
      let numbers = "\(all.count) items, \(files.count) files, \(files.filter { $0.size == 0 }.count) without a size"
      Self.journal.info("on disk: \(numbers, privacy: .public)")
      return files
    } catch {
      let known = error as NSError
      Self.journal.error("on disk: \(known.domain, privacy: .public) \(known.code, privacy: .public)")
      throw error
    }
  }
  private static let journal = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Soty", category: "system")
  private static func file(_ item: NSFileProviderItemProtocol) -> MacFile {
    let isGoing = item.isUploading == true || (item.uploadingError ?? nil) != nil
    let isComing = item.isDownloading == true || (item.downloadingError ?? nil) != nil
    return MacFile(
      id: item.itemIdentifier.rawValue, name: item.filename, parent: item.parentItemIdentifier.rawValue,
      size: (item.documentSize ?? nil)?.int64Value ?? 0, isFolder: item.contentType?.conforms(to: .directory) ?? false,
      isComing: isComing && !isGoing)
  }

  func place(_ domain: String, _ item: String?) async -> URL? {
    try? await manager(domain).getUserVisibleURL(for: item.map { .init($0) } ?? .rootContainer)
  }
  func isHere(_ file: URL) -> Bool {
    var state = stat()
    return lstat(file.path, &state) == 0 && state.st_flags & UInt32(SF_DATALESS) == 0
  }
  /// The disk does not write down every reading, and the Finder does not know about every program.
  func opened(_ file: URL) -> Date? {
    let read = (try? file.resourceValues(forKeys: [.contentAccessDateKey]))?.contentAccessDate
    let used = MDItemCreateWithURL(nil, file as CFURL).flatMap { MDItemCopyAttribute($0, kMDItemLastUsedDate) as? Date }
    return [read, used].compactMap { $0 }.max()
  }
  func evict(_ domain: String, _ item: String) async -> Bool {
    (try? await manager(domain).evictItem(identifier: .init(item))) != nil
  }
  /// The system answers when it has written the wish down, and the file comes later.
  func fetch(_ domain: String, _ item: String) async throws {
    let whole = NSRange(location: NSNotFound, length: 0)
    try await manager(domain).requestDownloadForItem(withIdentifier: .init(item), requestedRange: whole)
    let end = Date().addingTimeInterval(Self.longest)
    while let place = await self.place(domain, item), Date() < end {
      if isHere(place) { return }
      try await Task.sleep(nanoseconds: 1_000_000_000)
    }
    throw CocoaError(.fileReadUnknown)
  }

  // This Mac -------------------------------------------------------------------------------------

  func freeRoom() -> Int64 {
    let values = try? FileManager.default.homeDirectoryForCurrentUser.resourceValues(
      forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    return values?.volumeAvailableCapacityForImportantUsage ?? 0
  }
  func isSparing() -> Bool { ProcessInfo.processInfo.isLowPowerModeEnabled }
  private var isPlugged: Bool {
    guard let power = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() else { return false }
    let source = IOPSGetProvidingPowerSourceType(power)?.takeUnretainedValue()
    return source as String? == kIOPMACPowerKey
  }
  func stayAwake(_ isBusy: Bool) {
    if isBusy, isPlugged {
      if awake == nil {
        awake = ProcessInfo.processInfo.beginActivity(options: .idleSystemSleepDisabled, reason: "Soty sends files")
      }
    } else if let token = awake {
      ProcessInfo.processInfo.endActivity(token)
      awake = nil
    }
  }

  func show(_ file: URL) async {
    await MainActor.run {
      let isFolder = (try? file.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
      if isFolder { NSWorkspace.shared.open(file) } else { NSWorkspace.shared.activateFileViewerSelecting([file]) }
    }
  }
  func open(_ address: URL) async {
    guard ["https", "http"].contains(address.scheme) else { return }
    _ = await MainActor.run { NSWorkspace.shared.open(address) }
  }
}

// Notices ----------------------------------------------------------------------------------------

extension FolderSystem: UNUserNotificationCenterDelegate {
  /// A click may be what has started Soty.
  func expectClicks() { UNUserNotificationCenter.current().delegate = self }

  func askForNotices() async { askNow() }
  /// The answer of the person is not waited for.
  private func askNow() {
    expectClicks()
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { _, _ in }
  }
  func tell(_ notice: MacNotice) async {
    expectClicks()
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.userInfo["click"] = try? JSONEncoder().encode(notice.click)
    if let button = notice.button {
      content.userInfo["button"] = try? JSONEncoder().encode(button.click)
      content.categoryIdentifier = button.title
      let known = lock.withLock { () -> Set<UNNotificationCategory> in
        categories[button.title] = UNNotificationCategory(
          identifier: button.title, actions: [.init(identifier: "button", title: button.title)], intentIdentifiers: [])
        return Set(categories.values)
      }
      UNUserNotificationCenter.current().setNotificationCategories(known)
    }
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
  }
  func withdraw(_ notice: String) async {
    UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [notice])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) { completionHandler([.banner, .list]) }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    defer { completionHandler() }
    if response.actionIdentifier == UNNotificationDismissActionIdentifier { return }
    let name = response.actionIdentifier == "button" ? "button" : "click"
    let bytes = response.notification.request.content.userInfo[name] as? Data
    if let click = bytes.flatMap({ try? JSONDecoder().decode(MacNotice.Click.self, from: $0) }) { pressed(click) }
  }
}

// ------------------------------------------------------------------------------------------------

/// All that an enumerator of the system has to say.
private final class Listing: NSObject, NSFileProviderEnumerationObserver, @unchecked Sendable {
  private let enumerator: NSFileProviderEnumerator
  private let lock = NSLock()
  private var found: [NSFileProviderItemProtocol] = []
  private var end: CheckedContinuation<[NSFileProviderItemProtocol], Error>?

  private init(_ enumerator: NSFileProviderEnumerator) { self.enumerator = enumerator }

  static func of(_ enumerator: NSFileProviderEnumerator) async throws -> [NSFileProviderItemProtocol] {
    let listing = Listing(enumerator)
    defer { withExtendedLifetime(listing) { enumerator.invalidate() } }
    return try await withCheckedThrowingContinuation { end in
      listing.end = end
      DispatchQueue.global().asyncAfter(deadline: .now() + FolderSystem.patience) { [weak listing] in
        listing?.finish(.failure(CocoaError(.fileReadUnknown)))
      }
      // The header of the system asks for an empty page here: the pages sorted by name and by date are for the lists
      // of an extension.
      enumerator.enumerateItems(for: listing, startingAt: NSFileProviderPage(Data()))
    }
  }

  func didEnumerate(_ updatedItems: [NSFileProviderItemProtocol]) { lock.withLock { found += updatedItems } }
  func finishEnumerating(upTo nextPage: NSFileProviderPage?) {
    guard let nextPage else { return finish(.success(lock.withLock { found })) }
    enumerator.enumerateItems(for: self, startingAt: nextPage)
  }
  func finishEnumeratingWithError(_ error: Error) { finish(.failure(error)) }

  private func finish(_ result: Result<[NSFileProviderItemProtocol], Error>) {
    let end = lock.withLock { () -> CheckedContinuation<[NSFileProviderItemProtocol], Error>? in
      defer { self.end = nil }
      return self.end
    }
    end?.resume(with: result)
  }
}
