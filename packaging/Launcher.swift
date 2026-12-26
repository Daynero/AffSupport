import AppKit
import CoreFoundation
import Darwin
import FinderSync
import Foundation
import OSLog

private let agentPort = __AGENT_PORT__
private let agentBaseURL = URL(string: "http://127.0.0.1:\(agentPort)")!
private let applicationName = "__APP_NAME__"
private let instanceLockName = "__INSTANCE_LOCK_NAME__"
private let supportDirectoryName = "__SUPPORT_DIRECTORY_NAME__"
private let expectedVersion = "__APP_VERSION__"
private let expectedBuildNumber = "__BUILD_NUMBER__"
private let expectedBuildID = "__BUILD_ID__"
private let expectedAPIVersion = __API_VERSION__
private let releaseChannel = "__RELEASE_CHANNEL__"
private let effectiveSupportDirectoryName: String = {
  do {
    let name = try NativeUpdateFixtureProfile.supportDirectoryName(
      base: supportDirectoryName, channel: releaseChannel, info: Bundle.main.infoDictionary ?? [:])
    if name != supportDirectoryName {
      guard let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      else { fatalError("NATIVE_UPDATE_PROFILE_UNAVAILABLE") }
      try NativeUpdateFixtureProfile.prepareDirectory(root: root, name: name)
    }
    return name
  } catch {
    // Never fall back to the owner's normal profile on a malformed test bundle.
    fatalError("NATIVE_UPDATE_PROFILE_INVALID")
  }
}()
private let sourceRevision = "__SOURCE_REVISION__"
private let nativeToken = [UUID(), UUID()].map(\.uuidString).joined()
private let finderActionPasteboardType = NSPasteboard.PasteboardType("com.wishly.finder-action")
/// Holds the build (version+build number) the Finder hint was last shown for. The 1.8.4
/// key, `didOfferFinderImageConversionV1`, was a bare flag; it is left unread, so everyone
/// who saw that offer is asked once more by the first build that carries this check.
private let finderIntegrationOfferKey = "didOfferFinderExtensionBuildV2"
private let launcherLogger = Logger(
  subsystem: Bundle.main.bundleIdentifier ?? "SotyAgent",
  category: "finder-actions"
)
private let updateHandoffExitStatus: Int32 = 76

/// The Finder bridge token changes every time the native host starts, so it
/// cannot be used by a newly installed host to reach an older Agent. Keep a
/// separate, user-private token in Application Support for the narrow update
/// drain endpoint. It has no filesystem or tool privileges.
private func validUpdateHandoffToken(_ raw: String) -> String? {
  let token = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard
    token.count >= 64,
    token.count <= 160,
    token.allSatisfy({ character in
      character.isASCII && (character.isLetter || character.isNumber || character == "-")
    })
  else { return nil }
  return token
}

private func readUpdateHandoffToken(at url: URL) -> String? {
  guard let raw = try? String(contentsOf: url, encoding: .utf8) else { return nil }
  return validUpdateHandoffToken(raw)
}

private func createUpdateHandoffToken(_ token: String, at url: URL) -> Bool {
  let descriptor = url.path.withCString {
    Darwin.open($0, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, S_IRUSR | S_IWUSR)
  }
  guard descriptor >= 0 else { return false }
  let bytes = Array((token + "\n").utf8)
  let wroteAll = bytes.withUnsafeBytes { buffer -> Bool in
    guard let base = buffer.baseAddress else { return false }
    var offset = 0
    while offset < buffer.count {
      let written = Darwin.write(descriptor, base.advanced(by: offset), buffer.count - offset)
      guard written > 0 else { return false }
      offset += Int(written)
    }
    return true
  }
  Darwin.close(descriptor)
  if !wroteAll { _ = Darwin.unlink(url.path) }
  return wroteAll
}

private func loadOrCreateUpdateHandoffToken() -> String? {
  let manager = FileManager.default
  guard
    let root = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
  else { return nil }
  let directory = root.appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true)
  do {
    try manager.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700]
    )
  } catch {
    return nil
  }
  let tokenURL = directory.appendingPathComponent("agent-update-handoff-token")
  if let token = readUpdateHandoffToken(at: tokenURL) { return token }
  let token = [UUID(), UUID()].map(\.uuidString).joined()
  if createUpdateHandoffToken(token, at: tokenURL) { return token }
  // A second launcher may have created the token between our read and O_EXCL.
  return readUpdateHandoffToken(at: tokenURL)
}

private let updateHandoffToken = loadOrCreateUpdateHandoffToken()

private struct AgentHealth: Decodable {
  let product: String
  let ready: Bool
  let buildId: String?
  let apiVersion: Int?
  let sourceRevision: String?
  let nativeStartupId: String?
  let busy: Bool?
}

private struct InstalledRelease: Decodable {
  let buildId: String
  let sourceRevision: String
}

/// What the Finder extension puts on the service pasteboard and what the Agent's
/// `POST /native/actions` takes, unchanged. `format` exists only for image conversion.
private struct FinderActionPayload: Codable {
  let kind: String
  let paths: [String]
  let format: String?
}

private let finderActionKinds: Set<String> = [
  "transcription", "compress", "compress-trim", "image-conversion",
]

/// `POST /native/actions` answers 202 with the accepted items.
private struct FinderActionAccepted: Decodable {
  let items: [FinderActionAcceptedItem]
}

private struct FinderActionAcceptedItem: Decodable {
  let id: String
  let status: String
}

/// One entry of `GET /native/activity`; the launcher reads only what decides
/// whether a pending id is finished and how to say why it failed.
private struct FinderActivityItem: Decodable {
  let id: String
  /// Nil only from the legacy feed, which held image conversions alone.
  let kind: String?
  let name: String?
  let status: String
  // Double, not Int: the contract says integer, but one fractional value must not make
  // the whole feed undecodable and stall every pending item.
  let progress: Double?
  let errorCode: String?
  let error: String?
  // Read only to find the items of a request whose answer never came.
  var inputPath: String? = nil
  var createdAt: Double? = nil
}

private struct FinderActivityResponse: Decodable {
  let items: [FinderActivityItem]
  let summary: FinderActivitySummary?
}

/// The batch as a whole: the menu-bar arc shows its progress, not one file's.
private struct FinderActivitySummary: Decodable {
  let progress: Double?
}

/// What the menu-bar icon needs from the activity feed.
private struct FinderActivityPicture {
  var current: FinderActivityItem?
  var progress: Double = 0
  var queued = 0
  var failed = false
  var empty = true

  init() {}

  init(items: [FinderActivityItem], summary: FinderActivitySummary?) {
    // The feed is ordered by createdAt, so the first item being worked on is the current one.
    current = items.first { $0.status == "processing" }
    progress = summary?.progress ?? current?.progress ?? 0
    queued = items.filter { $0.status == "queued" }.count
    failed = items.contains { $0.status == "failed" }
    empty = items.isEmpty
  }
}

/// `GET /native/activity`, or the pre-actions `GET /native/media-actions` read as one.
private func decodeFinderActivity(_ data: Data, legacy: Bool) -> FinderActivityResponse? {
  guard legacy else { return try? JSONDecoder().decode(FinderActivityResponse.self, from: data) }
  guard let state = try? JSONDecoder().decode(LegacyFinderActionStateResponse.self, from: data)
  else { return nil }
  return FinderActivityResponse(
    items: state.jobs.map {
      FinderActivityItem(
        id: $0.id, kind: "image-conversion", name: nil, status: $0.status, progress: nil,
        errorCode: $0.errorCode, error: $0.error)
    },
    summary: nil)
}

/// The sign inside the rim for a feed `kind`; both compressions share one.
private func obidokTask(forActivityKind kind: String?) -> ObidokTask {
  switch kind {
  case "transcription": .transcription
  case "compress", "compress-trim": .compression
  default: .conversion
  }
}

// The pre-actions Agent: `POST /native/media-actions/images/convert` answers with `jobs`,
// and `GET /native/media-actions` lists them. Used only while an older Agent is still
// running during an update, and only for image conversion.
private struct LegacyFinderActionResponse: Decodable {
  let jobs: [FinderActionAcceptedItem]
}

private struct LegacyFinderActionJob: Decodable {
  let id: String
  let status: String
  let errorCode: String?
  let error: String?
}

private struct LegacyFinderActionStateResponse: Decodable {
  let jobs: [LegacyFinderActionJob]
}

/// 30 minutes of 0.5 s polls in which no pending Finder item moved.
private let finderPollStallLimit = 3_600
/// Polls an accepted id may be absent from the activity feed before it is let go.
private let finderMissingPollLimit = 4

/// How long `POST /native/actions` may take. The Agent answers once the files are queued, but
/// a loaded Mac or a slow disk can hold even that back.
private let finderActionTimeout: TimeInterval = 60

/// After a lost answer, how many times (two seconds apart) the feed is asked for the files.
private let finderConfirmAttempts = 15

/// The request left and no answer came: the Agent may well be doing the work, so this is not
/// a refusal. A connection that was never made is one.
private func finderAnswerWasLost(_ error: Error?) -> Bool {
  guard let code = (error as? URLError)?.code else { return false }
  return code == .timedOut || code == .networkConnectionLost
}

/// What the person reads when the Agent does not take a Finder action. Every refusal
/// is said; a 501 is not a network fault, so it names what this Soty cannot do.
private func finderRejectionMessage(kind: String, status: Int?) -> Phrase {
  let deed: Phrase.FinderDeed
  switch kind {
  case "transcription": deed = .transcribe
  case "compress": deed = .compress
  case "compress-trim": deed = .compressTrim
  default: deed = .convert
  }
  switch status {
  case 400: return .finderBadFiles
  case 404: return .finderRestarting(deed)
  case 409: return .finderUpdating
  case 501: return .finderUnsupported(deed)
  default: return .finderNotHandedOver
  }
}

/// `POST /native/actions` refuses transcription and compression with 403
/// `{error:"ENTITLEMENT_REQUIRED", reason}` when the Agent holds no valid proof of the
/// account. No subscription is involved: every active account gets that proof by signing in.
/// `missing` — nobody is signed in here; `expired` — somebody is, but Soty has not been
/// opened online for so long that the proof ran out.
private struct NativeActionRefusal: Decodable {
  let error: String?
  let reason: String?
}

private func entitlementRefusal(status: Int?, body: Data?) -> NativeActionRefusal? {
  guard status == 403, let body,
    let refusal = try? JSONDecoder().decode(NativeActionRefusal.self, from: body),
    refusal.error == "ENTITLEMENT_REQUIRED"
  else { return nil }
  return refusal
}

/// The one sentence for that refusal. Only `missing` proves that nobody is signed in; anything
/// else asks to confirm the sign-in.
private func signInMessage(reason: String?) -> Phrase {
  reason == "missing" ? .signIn : .confirmSignIn
}

/// The hint about the Finder menu is shown only when macOS says the extension is turned
/// off (`enabled == false`), and once per build: the stored build is the one the person
/// was last asked about, so a closed hint stays closed until the next update. Unknown
/// (`nil`) never shows it.
private func shouldOfferFinderExtension(
  enabled: Bool?, offeredBuild: String?, currentBuild: String
) -> Bool {
  guard enabled == false else { return false }
  return offeredBuild != currentBuild
}

/// Version and build of this app, so that every update asks again (never empty).
private func finderOfferBuildIdentifier(info: [String: Any]) -> String {
  let version = info["CFBundleShortVersionString"] as? String ?? "0"
  let build = info["CFBundleVersion"] as? String ?? "0"
  return "\(version)+\(build)"
}

// Native startup evidence: closed fields only; no exception text or user paths.
private enum NativeStartupCode: String, Codable {
  case begin = "STARTUP_BEGIN", nodeMissing = "STARTUP_NODE_MISSING", runtimeMissing = "STARTUP_RUNTIME_MISSING"
  case wrongArchitecture = "STARTUP_WRONG_ARCHITECTURE", spawnFailed = "STARTUP_SPAWN_FAILED"
  case exited = "STARTUP_EXITED_BEFORE_READY", interrupted = "STARTUP_INTERRUPTED", ready = "STARTUP_READY"
}
private enum NativeStartupStage: String, Codable { case boot, runtime_check, spawn, readiness, terminal }
private struct NativeStartupRecord: Codable {
  let schemaVersion: Int
  let attemptId: String
  let timeMs: Int64
  let stage: NativeStartupStage
  let code: NativeStartupCode
  let architecture: String
  let buildId: String
}
private func recordNativeStartup(_ stage: NativeStartupStage, _ code: NativeStartupCode, _ attempt: UUID) {
  let manager = FileManager.default
  guard let base = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return }
  let directory = base.appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true)
  let file = directory.appendingPathComponent("native-startup.json")
  do {
    try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var records: [NativeStartupRecord] = []
    if let attributes = try? manager.attributesOfItem(atPath: file.path), let size = attributes[.size] as? NSNumber, size.intValue <= 32768,
       let bytes = try? Data(contentsOf: file), let decoded = try? JSONDecoder().decode([NativeStartupRecord].self, from: bytes) {
      records = decoded.filter { $0.schemaVersion == 1 && UUID(uuidString: $0.attemptId) != nil && ["arm64", "x64"].contains($0.architecture) && $0.buildId.range(of: "^[A-Za-z0-9.+-]{1,128}$", options: .regularExpression) != nil }.suffix(31).map { $0 }
    }
    #if arch(x86_64)
    let architecture = "x64"
    #else
    let architecture = "arm64"
    #endif
    records.append(NativeStartupRecord(schemaVersion: 1, attemptId: attempt.uuidString.lowercased(), timeMs: Int64(Date().timeIntervalSince1970 * 1000), stage: stage, code: code, architecture: architecture, buildId: expectedBuildID))
    try JSONEncoder().encode(records).write(to: file, options: .atomic)
    try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
  } catch { /* Missing local evidence remains unknown, never a guessed startup cause. */ }
}
private func nativeStartupFailureCode(_ error: Error) -> NativeStartupCode {
  var failure: NSError? = error as NSError
  for _ in 0..<8 {
    guard let current = failure else { break }
    if current.domain == NSPOSIXErrorDomain && current.code == Int(EBADARCH) { return .wrongArchitecture }
    failure = current.userInfo[NSUnderlyingErrorKey] as? NSError
  }
  return .spawnFailed
}
private func recordInterruptedNativeStartup(_ child: Process?, _ ready: Bool, _ attempt: UUID) {
  if child != nil && !ready { recordNativeStartup(.terminal, .interrupted, attempt) }
}
// End native startup evidence.

// First launch: the one start on which Soty opens its website by itself (070, owner
// 2026-11-24). A newcomer's first start goes straight to the menu bar, while everything
// Soty does is controlled on the site, so they never found their way back to the tab they
// downloaded it from. Every later start stays quiet.
private let firstLaunchMarkerName = "first-launch-site-opened"
/// Files the Agent writes on its first start. Any of them means Soty has already run for
/// this user here — an install from before the marker existed, or an update of one.
private let existingAgentStateNames = ["state.json", "session-token.json"]

/// Whether this start is the first for this user on this Mac, decided once and recorded.
///
/// The marker is created exclusively, so two launches racing each other cannot both open
/// the site, and it is written even when the answer is no, so the question is never asked
/// again. A support directory that cannot be written answers no: a site opened on every
/// start would be worse than one never opened.
func claimFirstLaunch(directory: URL, suppressed: Bool) -> Bool {
  guard !suppressed else { return false }
  let manager = FileManager.default
  let marker = directory.appendingPathComponent(firstLaunchMarkerName)
  if manager.fileExists(atPath: marker.path) { return false }
  let ranBefore = existingAgentStateNames.contains {
    manager.fileExists(atPath: directory.appendingPathComponent($0).path)
  }
  do {
    try manager.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  } catch {
    return false
  }
  let descriptor = marker.path.withCString {
    Darwin.open($0, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, S_IRUSR | S_IWUSR)
  }
  guard descriptor >= 0 else { return false }
  Darwin.close(descriptor)
  return !ranBefore
}

/// Where the first start lands: the spaces route, which opens the space this browser last
/// used, the list of spaces, or sign-in first — the place the download tab moves on to.
func firstLaunchSiteURL(origin: String) -> URL? {
  guard
    let base = URL(string: origin),
    let scheme = base.scheme, ["https", "http"].contains(scheme),
    base.host != nil
  else { return nil }
  return base.appendingPathComponent("team")
}

/// Which site the first start opens. A next build is the production build byte for byte
/// (promote ships the bytes tested on next), so the build cannot say it came from next; the
/// one thing that can is this Mac's own opt-in to next updates (`SotyUpdateChannel` =
/// `next`, see `NativeUpdateManifestChannel`). With it, and only when the built origin is
/// the production site the update manifests belong to, the first start opens the next
/// site those manifests name. A tester who has not opted in yet lands on production.
func firstLaunchSiteOrigin(built: String, info: [String: Any], preference: Any?) -> String {
  func site(_ manifest: Any?) -> String? {
    guard let value = manifest as? String, let url = URLComponents(string: value),
      url.scheme == "https", let host = url.host, !host.isEmpty, url.port == nil,
      url.path == "/.well-known/wishly/stable.json"
    else { return nil }
    return "https://\(host)"
  }
  guard preference as? String == "next",
    let production = site(info["SotyUpdateManifestURL"]), production == built,
    let next = site(info["SotyUpdateNextManifestURL"]), next != production
  else { return built }
  return next
}
// End first launch.

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationWillTerminate(_ notification: Notification) {
    recordInterruptedNativeStartup(process, agentReady, nativeStartupAttempt)
  }
  private var nativeUpdates: NativeAppUpdateCoordinator?
  private var nativeUpdateStartupFailed = false
  private var nativeUpdateInitializationAttempted = false
  private var process: Process?
  private var stderrText = ""
  private var readinessTimer: Timer?
  private var handoffTimer: Timer?
  private var updateMonitorTimer: Timer?
  private var updateWaitTimer: Timer?
  private var readinessAttempts = 0
  private var handoffAttempts = 0
  private var portWaitAttempts = 0
  private var waitingForPreviousAgent = false
  private var portOwnerStopRequested = false
  private var updateDrainRequestInFlight = false
  private var installedUpdatePending = false
  private var statusItem: NSStatusItem?
  private var lockFD: Int32 = -1
  private var quitChosen = false
  private var isTerminating = false
  private var restartingIntoInstalledBuild = false
  private var restartPolicy = AgentRestartPolicy()
  /// The one start waiting for its pause to end; nil when none is.
  private var agentRestartTimer: Timer?
  private var agentGroup: AgentProcessGroup?
  /// The agent being started now replaces one that stopped by itself.
  private var restartingAgent = false
  private var pendingFinderActions: [FinderActionPayload] = []
  private var nativeStartupAttempt = UUID()
  private var agentReady = false
  /// Set once, on the first start for this user (see `claimFirstLaunch`).
  private var openSiteWhenReady = false
  /// Another copy of Soty was asked to leave so that this one can work.
  private var replacedRunningCopy = false
  /// «Open Soty» was chosen while no agent answered.
  private var openInterfaceWhenAnswered = false
  /// login, manual or update — how this launcher was started (packages/shared/src/login-item.ts).
  private var startReason = "manual"
  /// «Open Soty at Login» (packaging/MenuBar/LoginItem.swift); only the lock owner applies it.
  private lazy var loginItem: LoginItemController? = {
    guard
      let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
        .first
    else { return nil }
    return LoginItemController(
      directory: root.appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true),
      // On for released builds; a beta, dev or test-fixture bundle on a developer's Mac is not.
      enabledByDefault: releaseChannel == "stable" && effectiveSupportDirectoryName == supportDirectoryName
    )
  }()
  private weak var loginItemMenuItem: NSMenuItem?
  /// The language of every word below (packaging/MenuBar/Words.swift).
  private lazy var language = LanguageChoice(
    directory: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true))
  private weak var openMenuItem: NSMenuItem?
  private weak var versionMenuItem: NSMenuItem?
  private weak var quitMenuItem: NSMenuItem?
  private var folderMenu: FolderMenu?
  /// What the update row says now, to be said anew in another language.
  private var shownUpdateStatus: Phrase?
  /// The folders of the spaces (packaging/FolderProvider/App); nil in a Soty without their extension.
  private lazy var spaceFolders = FolderService(
    support: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true),
    language: language.current)
  /// The first start opens the site; the Finder offer, 1.5 s after readiness, landed on
  /// top of the page the person came for and took its focus (070 T069). On that start it
  /// waits: the offer is not marked as made, so the next start of Soty makes it.
  private var finderOfferDeferred = false
  private var finderEnableWatchTimer: Timer?
  private var pendingFinderJobIDs = Set<String>()
  private var finderPollScheduled = false
  private var finderPollInFlight = false
  /// Polls in a row in which no pending item moved. Transcription and compression run
  /// for many minutes, so the limit is on silence, not on total time.
  private var finderPollStalls = 0
  private var finderPendingSnapshot: [String: String] = [:]
  private var finderMissingPolls: [String: Int] = [:]
  /// True while the pending ids came from an Agent that predates `/native/actions`.
  private var finderPollUsesLegacyFeed = false
  private var lastFinderFailure: Phrase?
  /// Why, when the agent named a cause a person can act on.
  private var lastFinderFailureReason: Phrase?
  private var busyPollTimer: Timer?
  private var busyPollInFlight = false
  private var agentBusy = false
  /// Health polls in a row the Agent did not answer; two make the icon say «offline».
  private var healthMisses = 0
  private var agentOffline = false
  /// What the last activity snapshot said; drives the icon between Finder polls.
  private var activityPicture = FinderActivityPicture()
  private var activityPollInFlight = false
  /// True when the shown failure came from a `failed` item in the feed: clearing the
  /// feed (from the widget) then clears it too. Refusals that never reached the feed
  /// stay until the person reads them.
  private var lastFinderFailureFromFeed = false
  /// Set when the failure is one plain sentence (no subscription): the menu item and the
  /// alert say it instead of «Finder action failed».
  private var lastFinderFailureHeadline: Phrase?
  /// Several actions refused at once must open Soty's window once, not once each.
  private var lastSignInPromptAt: Date?
  private var statusIcon: ObidokStatusIcon?
  private var statusMenu: NSMenu?
  private lazy var widget: SotyWidgetController = {
    let widget = SotyWidgetController(
      agentBaseURL: agentBaseURL, inspectable: releaseChannel != "stable"
    ) { [weak self] in self?.statusItem?.button }
    widget.setLanguage(language.current)
    return widget
  }()
  private weak var finderStatusItem: NSMenuItem?
  private weak var finderIntegrationItem: NSMenuItem?
  private weak var updateStatusItem: NSMenuItem?
  private weak var restartUpdateItem: NSMenuItem?

  func applicationWillFinishLaunching(_ notification: Notification) {
    // The open-application event that says «login item» is current only now.
    if ProcessInfo.processInfo.environment["AGENT_UPDATE_HANDOFF"] == "1" {
      startReason = "update"
    } else if launchedAsLoginItem() {
      startReason = "login"
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    guard installedLocationAllowed() else {
      showFailure(
        .moveToApplications, details: say(.moveToApplicationsWhy)
      )
      return
    }
    NSApp.servicesProvider = self
    NSUpdateDynamicServices()
    launcherLogger.notice(
      "Registered Finder action service provider for \(applicationName, privacy: .public)"
    )
    installMenuBarItem()
    beginInstalledBuildMonitoring()
    if acquireInstanceLock() {
      // Asked before the Agent starts: its first start writes the very state that says
      // Soty has run here before.
      openSiteWhenReady = decideFirstLaunch()
      finderOfferDeferred = openSiteWhenReady
      loginItem?.reconcileAtStart()
      spaceFolders?.start()
      initializeNativeUpdates()
      startAgentWhenPortIsFree()
    } else if ProcessInfo.processInfo.environment["AGENT_UPDATE_HANDOFF"] == "1" {
      beginHandoff()
    } else {
      handleExistingInstance()
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// Soty opened again while it runs, which is what the page advises when the agent is silent.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    endRestartPause()
    return true
  }

  /// Only a Soty with the folder of a space says in its Info.plist that it opens anything.
  func application(_ application: NSApplication, open urls: [URL]) { spaceFolders?.openFiles(urls) }

  func applicationDidBecomeActive(_ notification: Notification) {
    updateFinderIntegrationItem()
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if nativeUpdates?.permitsQuit == false {
      quitChosen = false
      return .terminateCancel
    }
    if lockFD >= 0, quitChosen || quitAskedFromOutside() { markQuitByPerson() }
    isTerminating = true
    readinessTimer?.invalidate()
    handoffTimer?.invalidate()
    updateMonitorTimer?.invalidate()
    updateWaitTimer?.invalidate()
    busyPollTimer?.invalidate()
    cancelAgentRestart()
    NSApp.servicesProvider = nil
    if let process, process.isRunning {
      process.terminate()
      // The agent gives itself 20 s to stop. One that hangs must not keep Soty from closing.
      DispatchQueue.global().asyncAfter(deadline: .now() + 25) {
        if process.isRunning { _ = Darwin.kill(process.processIdentifier, SIGKILL) }
      }
      process.waitUntilExit()
      if process.terminationReason == .uncaughtSignal { agentGroup?.stopLeftovers() }
    }
    return .terminateNow
  }

  /// «Quit» sent by another program, such as Activity Monitor. A log-out or a shutdown sends the
  /// same event with a reason in it, and after those Soty goes on with its work.
  private func quitAskedFromOutside() -> Bool {
    guard let event = NSAppleEventManager.shared().currentAppleEvent,
      event.eventClass == AEEventClass(kCoreEventClass),
      event.eventID == AEEventID(kAEQuitApplication)
    else { return false }
    return event.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) == nil
  }

  /// Read by the next agent (crash-resume.ts): only after this does unfinished work stay waiting.
  private func markQuitByPerson() { try? Data().write(to: quitMark) }

  private var quitMark: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true)
      .appendingPathComponent("quit-by-person")
  }

  private func initializeNativeUpdates() {
    guard lockFD >= 0, !nativeUpdateInitializationAttempted else { return }
    nativeUpdateInitializationAttempted = true
    if Bundle.main.object(forInfoDictionaryKey: "SotyNativeUpdatesEnabled") as? Bool == true {
        do {
          let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(effectiveSupportDirectoryName)
          nativeUpdates = try NativeAppUpdateCoordinator(support: support, channel: releaseChannel,
            target: NativeUpdateBuildPolicy.target, version: expectedVersion, buildId: expectedBuildID,
            revision: sourceRevision, agentURL: agentBaseURL)
          nativeUpdates?.onChange = { [weak self] in self?.refreshNativeUpdateMenu() }
          // A handoff proven not to have replaced this bundle gives the person their agent back.
          nativeUpdates?.onAgentRestartRequired = { [weak self] in
            guard let self, !self.isTerminating, self.process == nil else { return }
            self.cancelAgentRestart()
            self.startAgentWhenPortIsFree()
          }
          refreshNativeUpdateMenu()
        } catch {
          nativeUpdateStartupFailed = true
          shownUpdateStatus = .updateNeedsAttention
          updateStatusItem?.title = say(.updateNeedsAttention)
          updateStatusItem?.isHidden = false
        }
      }
  }

  private func refreshNativeUpdateMenu() {
    guard let updater = nativeUpdates else { return }
    shownUpdateStatus = updater.menuTitle()
    updateStatusItem?.title = say(updater.menuTitle())
    updateStatusItem?.isEnabled = true
    updateStatusItem?.isHidden = false
    updateStatusItem?.action = #selector(checkForNativeUpdate)
    updateStatusItem?.target = self
  }

  @objc private func checkForNativeUpdate() {
    if process?.isRunning != true, agentRestartTimer == nil, let help = URL(string: "__PUBLIC_SITE_ORIGIN__") {
      NSWorkspace.shared.open(help)
      return
    }
    nativeUpdates?.requestCheck(); openInterface()
  }

  private func installedLocationAllowed() -> Bool {
    if releaseChannel != "stable"
      || ProcessInfo.processInfo.environment["WISHLY_ALLOW_UNINSTALLED_AGENT"] == "1"
    {
      return true
    }
    let path = Bundle.main.bundleURL.resolvingSymlinksInPath().standardizedFileURL.path
    let roots = [
      "/Applications",
      FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Applications").path,
    ]
    return roots.contains { path.hasPrefix($0 + "/") }
  }

  private func acquireInstanceLock() -> Bool {
    if lockFD >= 0 { return true }
    let lockURL = FileManager.default.temporaryDirectory
      .appendingPathComponent(instanceLockName)
    let candidate = Darwin.open(lockURL.path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
    guard candidate >= 0 else { return false }
    guard flock(candidate, LOCK_EX | LOCK_NB) == 0 else {
      Darwin.close(candidate)
      return false
    }
    lockFD = candidate
    return true
  }

  private func installMenuBarItem() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let button = item.button {
      statusIcon = ObidokStatusIcon(button: button, name: applicationName) { [weak self] phrase in
        self?.say(phrase) ?? phrase.logged
      }
      // Left click toggles the widget; right click and control-click open the menu.
      // The menu is attached only while it is shown, or AppKit would open it on every click.
      button.target = self
      button.action = #selector(statusItemClicked(_:))
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }
    let menu = NSMenu()
    let openItem = menu.addItem(
      withTitle: say(.openSoty),
      action: #selector(openInterface),
      keyEquivalent: "o"
    )
    openItem.target = self
    openMenuItem = openItem
    if spaceFolders != nil {
      folderMenu = FolderMenu(menu: menu, above: openItem) { [weak self] phrase in
        self?.say(phrase) ?? phrase.logged
      }
      folderMenu?.refresh()
    }
    let versionItem = menu.addItem(
      withTitle: say(.version(expectedVersion)),
      action: nil,
      keyEquivalent: ""
    )
    versionItem.isEnabled = false
    versionMenuItem = versionItem
    let loginMenuItem = menu.addItem(
      withTitle: say(.openAtLogin),
      action: #selector(toggleLoginItem),
      keyEquivalent: ""
    )
    loginMenuItem.target = self
    loginItemMenuItem = loginMenuItem
    let updateItem = menu.addItem(
      withTitle: "",
      action: nil,
      keyEquivalent: ""
    )
    updateItem.isEnabled = false
    updateItem.isHidden = true
    updateStatusItem = updateItem
    let restartItem = menu.addItem(
      withTitle: say(.restartSotyNow),
      action: #selector(restartSotyNow),
      keyEquivalent: ""
    )
    restartItem.target = self
    restartItem.isHidden = true
    restartUpdateItem = restartItem
    let integrationItem = menu.addItem(
      withTitle: say(.finderEnable),
      action: #selector(manageFinderIntegration),
      keyEquivalent: ""
    )
    integrationItem.target = self
    finderIntegrationItem = integrationItem
    updateFinderIntegrationItem()
    let finderItem = menu.addItem(
      withTitle: "",
      action: #selector(showFinderFailureDetails),
      keyEquivalent: ""
    )
    finderItem.target = self
    finderItem.isHidden = true
    finderStatusItem = finderItem
    menu.addItem(.separator())
    let quitItem = menu.addItem(
      withTitle: say(.quit(applicationName)),
      action: #selector(quit),
      keyEquivalent: "q"
    )
    quitItem.target = self
    quitMenuItem = quitItem
    statusMenu = menu
    statusItem = item
  }

  @objc private func statusItemClicked(_ sender: NSStatusBarButton) {
    endRestartPause()
    let event = NSApp.currentEvent
    let wantsMenu = event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true
    // Without an answering Agent there is no widget page to show; the menu (Open, Quit,
    // update state) is what helps then.
    if wantsMenu || !agentReady || agentOffline {
      showStatusMenu()
    } else {
      widget.toggleFromIcon()
    }
  }

  private func refreshLoginItemMenu() {
    guard let item = loginItemMenuItem else { return }
    let status = loginItem?.status ?? "unsupported"
    item.isHidden = loginItem == nil
    item.state = status == "enabled" ? .on : .off
    item.title = say(status == "blocked" ? .openAtLoginBlocked : .openAtLogin)
  }

  @objc private func toggleLoginItem() {
    guard let loginItem else { return }
    if loginItem.status == "blocked" {
      loginItem.openSystemSettings()
      return
    }
    loginItem.setFromMenu(loginItem.status != "enabled")
    refreshLoginItemMenu()
  }

  private func showStatusMenu() {
    guard let statusItem, let statusMenu else { return }
    pollLanguage()
    refreshLoginItemMenu()
    widget.hide()
    statusItem.menu = statusMenu
    statusItem.button?.performClick(nil)
    // performClick returns once the menu has closed.
    statusItem.menu = nil
  }

  private func say(_ phrase: Phrase) -> String { phrase.said(in: language.current) }

  /// The person chose another language in Soty: everything already on the screen is said anew.
  private func pollLanguage() {
    guard language.poll() else { return }
    openMenuItem?.title = say(.openSoty)
    folderMenu?.draw()
    versionMenuItem?.title = say(.version(expectedVersion))
    refreshLoginItemMenu()
    if let shownUpdateStatus { updateStatusItem?.title = say(shownUpdateStatus) }
    restartUpdateItem?.title = say(.restartSotyNow)
    updateFinderIntegrationItem()
    if lastFinderFailure != nil {
      finderStatusItem?.title = say(lastFinderFailureHeadline ?? .finderFailedDetails)
    }
    quitMenuItem?.title = say(.quit(applicationName))
    statusIcon?.languageChanged()
    widget.setLanguage(language.current)
    spaceFolders?.speak(language.current)
  }

  private func showUpdateStatus(_ message: Phrase, canRestartNow: Bool) {
    shownUpdateStatus = message
    updateStatusItem?.title = say(message)
    updateStatusItem?.isHidden = false
    restartUpdateItem?.isHidden = !canRestartNow
  }

  private func clearUpdateStatus() {
    if nativeUpdates != nil { refreshNativeUpdateMenu(); return }
    guard !installedUpdatePending, !waitingForPreviousAgent else { return }
    updateStatusItem?.isHidden = true
    restartUpdateItem?.isHidden = true
  }

  @objc private func restartSotyNow() {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.alertStyle = .informational
    alert.messageText = say(.restartQuestion)
    alert.informativeText = say(.restartExplanation)
    alert.addButton(withTitle: say(.restartConfirm))
    alert.addButton(withTitle: say(.restartCancel))
    guard alert.runModal() == .alertFirstButtonReturn else { return }

    if installedUpdatePending {
      restartIntoInstalledBuild()
      return
    }
    waitingForPreviousAgent = true
    showUpdateStatus(.updateFinishing, canRestartNow: true)
    forceStopPreviousAgent()
  }

  private func handleExistingInstance(attempt: Int = 0) {
    probeHealth(timeout: 0.5) { [weak self] health in
      guard let self, !self.isTerminating else { return }
      guard let health else {
        if attempt < 20 {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            self.handleExistingInstance(attempt: attempt + 1)
          }
        } else {
          self.waitingForPreviousAgent = true
          self.showUpdateStatus(
            .waitingForPrevious,
            canRestartNow: false
          )
          self.beginHandoff()
        }
        return
      }
      if self.matchesExpectedBuild(health) {
        if health.ready {
          NSApp.terminate(nil)
        } else if attempt < 20 {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            self.handleExistingInstance(attempt: attempt + 1)
          }
        } else {
          self.showUpdateStatus(.gettingReady, canRestartNow: false)
          DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            self.handleExistingInstance(attempt: 0)
          }
        }
        return
      }
      if self.shouldReplaceWithExpectedBuild(health) {
        self.waitForPreviousAgent(health)
      } else {
        NSApp.terminate(nil)
      }
    }
  }

  /// A legacy Agent can outlive its menu-bar host after a force quit. Never
  /// interrupt a task automatically: first ask a current Agent to drain using
  /// the private handoff protocol, then use the verified legacy fallback only
  /// once `/health` confirms it is idle.
  private func waitForPreviousAgent(_ health: AgentHealth) {
    waitingForPreviousAgent = true
    if health.busy != false {
      showUpdateStatus(
        health.busy == true
          ? .updateAfterTask
          : .updatePreparing,
        canRestartNow: true
      )
      // Current Agents understand a drain request even while work is active:
      // they finish it, refuse new tasks, and exit when every module is idle.
      // Older Agents simply reject the request, which leaves them untouched.
      requestPreviousAgentDrain(fallbackWhenIdle: false)
      beginPreviousAgentWait()
      return
    }

    showUpdateStatus(.updateFinishing, canRestartNow: true)
    requestPreviousAgentDrain(fallbackWhenIdle: true)
  }

  private func requestPreviousAgentDrain(fallbackWhenIdle: Bool) {
    guard !portOwnerStopRequested, !updateDrainRequestInFlight else { return }
    guard let updateHandoffToken else {
      if fallbackWhenIdle { stopPreviousAgentAfterIdle() }
      return
    }
    updateDrainRequestInFlight = true
    var request = URLRequest(
      url: agentBaseURL.appendingPathComponent("native/update/drain")
    )
    request.httpMethod = "POST"
    request.timeoutInterval = 1
    request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(updateHandoffToken, forHTTPHeaderField: "X-Wishly-Update-Token")
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["targetBuildId": expectedBuildID])
    URLSession.shared.dataTask(with: request) { [weak self] _, response, _ in
      let accepted = (response as? HTTPURLResponse)?.statusCode == 202
      DispatchQueue.main.async {
        guard let self, !self.isTerminating else { return }
        self.updateDrainRequestInFlight = false
        if accepted {
          self.portOwnerStopRequested = true
          self.beginPreviousAgentWait()
        } else if fallbackWhenIdle {
          self.stopPreviousAgentAfterIdle()
        }
      }
    }.resume()
  }

  private func stopPreviousAgentAfterIdle() {
    guard !portOwnerStopRequested else { return }
    portOwnerStopRequested = true
    terminateOtherHostInstances()
    // A legacy force-quit can leave only its Node child behind. It is safe to
    // stop only after both product health and the packaged command line match.
    _ = terminateVerifiedAgentListeningOnPort()
    beginPreviousAgentWait()
  }

  private func forceStopPreviousAgent() {
    portOwnerStopRequested = true
    terminateOtherHostInstances()
    _ = terminateVerifiedAgentListeningOnPort()
    beginPreviousAgentWait()
  }

  private func terminateOtherHostInstances() {
    let ownPID = ProcessInfo.processInfo.processIdentifier
    let others =
      NSRunningApplication
      .runningApplications(
        withBundleIdentifier: Bundle.main.bundleIdentifier ?? "local.video.compressor.test"
      )
      .filter { $0.processIdentifier != ownPID }
    for application in others { _ = application.terminate() }
    if !others.isEmpty { replacedRunningCopy = true }
  }

  private func terminateVerifiedAgentListeningOnPort() -> Bool {
    guard
      let pid = agentListenerPID(),
      pid != ProcessInfo.processInfo.processIdentifier,
      isBundledAgentProcess(pid)
    else { return false }
    let stopped = Darwin.kill(pid, SIGTERM) == 0 || errno == ESRCH
    if stopped {
      launcherLogger.notice("Requested graceful shutdown of legacy Agent PID \(pid, privacy: .public)")
    } else {
      launcherLogger.error("Could not stop legacy Agent PID \(pid, privacy: .public): errno \(errno, privacy: .public)")
    }
    return stopped
  }

  private func portListenerPIDs() -> Set<Int32> {
    guard
      let output = commandOutput(
        executable: "/usr/sbin/lsof",
        arguments: ["-nP", "-t", "-iTCP:\(agentPort)", "-sTCP:LISTEN"]
      )
    else { return [] }
    return Set(
      output
        .split(whereSeparator: { $0.isWhitespace })
        .compactMap { Int32(String($0)) }
        .filter { $0 > 1 }
    )
  }

  private func agentListenerPID() -> Int32? {
    let pids = portListenerPIDs()
    return pids.count == 1 ? pids.first : nil
  }

  private func portIsOccupied() -> Bool {
    !portListenerPIDs().isEmpty
  }

  private func isBundledAgentProcess(_ pid: Int32) -> Bool {
    guard
      let command = commandOutput(
        executable: "/bin/ps",
        arguments: ["-ww", "-p", String(pid), "-o", "command="]
      )
    else { return false }
    return command.contains("/Contents/Resources/runtime/node")
      && command.contains("/Contents/Resources/agent/dist/index.js")
  }

  private func commandOutput(executable: String, arguments: [String]) -> String? {
    let command = Process()
    command.executableURL = URL(fileURLWithPath: executable)
    command.arguments = arguments
    let output = Pipe()
    command.standardOutput = output
    command.standardError = FileHandle.nullDevice
    command.standardInput = FileHandle.nullDevice
    do {
      try command.run()
      command.waitUntilExit()
    } catch {
      return nil
    }
    guard command.terminationStatus == 0 else { return nil }
    return String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)
  }

  private func beginHandoff() {
    handoffAttempts = 0
    handoffTimer?.invalidate()
    handoffTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      self?.continueHandoff()
    }
    continueHandoff()
  }

  private func continueHandoff() {
    guard !isTerminating else { return }
    handoffAttempts += 1
    if acquireInstanceLock() {
      handoffTimer?.invalidate()
      handoffTimer = nil
      loginItem?.reconcileAtStart()
      spaceFolders?.start()
      portWaitAttempts = 0
      startAgentWhenPortIsFree()
    } else if handoffAttempts >= 48 {
      // Keep waiting rather than converting an ordinary update race into a
      // fatal technical alert. The menu item provides an explicit restart for
      // the rare case where the previous session never returns.
      handoffAttempts = 0
      showUpdateStatus(.waitingForPrevious, canRestartNow: true)
    }
  }

  private func startAgentWhenPortIsFree() {
    initializeNativeUpdates()
    probeHealth(timeout: 0.35) { [weak self] health in
      guard let self, !self.isTerminating else { return }
      if let health {
        self.openInterfaceIfAsked()
        if self.matchesExpectedBuild(health), health.ready {
          // An exact-build orphan is still safe to use. Do not spawn a
          // duplicate just because its old menu-bar host vanished.
          NSApp.terminate(nil)
          return
        }
        if !self.matchesExpectedBuild(health) {
          if self.shouldReplaceWithExpectedBuild(health) {
            self.waitForPreviousAgent(health)
          } else {
            NSApp.terminate(nil)
          }
          return
        }
        self.waitForPortToBecomeAvailable()
        return
      }
      if self.portIsOccupied() {
        self.waitForPortToBecomeAvailable()
        return
      }
      self.waitingForPreviousAgent = false
      self.portOwnerStopRequested = false
      self.updateDrainRequestInFlight = false
      self.updateWaitTimer?.invalidate()
      self.updateWaitTimer = nil
      self.clearUpdateStatus()
      self.spawnAgent()
    }
  }

  private func waitForPortToBecomeAvailable() {
    waitingForPreviousAgent = true
    let canRestartNow = agentListenerPID().map { isBundledAgentProcess($0) } ?? false
    showUpdateStatus(
      .waitingForPreviousLocal,
      canRestartNow: canRestartNow
    )
    beginPreviousAgentWait()
  }

  private func beginPreviousAgentWait() {
    // Every look that finds the port taken comes back here. Only the first one looks at once;
    // the timer brings the rest, or the looks would follow each other without a pause.
    guard !isTerminating, updateWaitTimer == nil else { return }
    updateWaitTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.checkPreviousAgentForHandoff()
    }
    checkPreviousAgentForHandoff()
  }

  private func checkPreviousAgentForHandoff() {
    probeHealth(timeout: 0.5) { [weak self] health in
      guard let self, !self.isTerminating else { return }
      if let health {
        if self.matchesExpectedBuild(health), health.ready {
          // The Agent became current while we were waiting; one healthy owner
          // is enough, so this duplicate host can disappear quietly.
          NSApp.terminate(nil)
          return
        }
        if self.shouldReplaceWithExpectedBuild(health) {
          self.waitForPreviousAgent(health)
        } else {
          NSApp.terminate(nil)
        }
        return
      }
      if self.portIsOccupied() {
        self.waitForPortToBecomeAvailable()
        return
      }
      self.updateWaitTimer?.invalidate()
      self.updateWaitTimer = nil
      self.waitingForPreviousAgent = false
      self.portOwnerStopRequested = false
      self.updateDrainRequestInFlight = false
      self.clearUpdateStatus()
      if self.acquireInstanceLock() {
        self.loginItem?.reconcileAtStart()
        self.spaceFolders?.start()
        self.startAgentWhenPortIsFree()
      } else {
        self.beginHandoff()
      }
    }
  }

  private func probeHealth(
    timeout: TimeInterval,
    completion: @escaping (AgentHealth?) -> Void
  ) {
    var request = URLRequest(url: agentBaseURL.appendingPathComponent("health"))
    request.timeoutInterval = timeout
    request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    URLSession.shared.dataTask(with: request) { data, response, _ in
      let statusOK = (response as? HTTPURLResponse)?.statusCode == 200
      let health =
        statusOK
        ? data.flatMap { try? JSONDecoder().decode(AgentHealth.self, from: $0) }
        : nil
      let recognized = health?.product == "local-video-compressor-agent" ? health : nil
      DispatchQueue.main.async { completion(recognized) }
    }.resume()
  }

  private func matchesExpectedBuild(_ health: AgentHealth) -> Bool {
    health.buildId == expectedBuildID && health.apiVersion == expectedAPIVersion
      && health.sourceRevision == sourceRevision
  }

  private func shouldReplaceWithExpectedBuild(_ health: AgentHealth) -> Bool {
    guard
      let currentBuildID = health.buildId,
      let comparison = compareBuildIDs(expectedBuildID, currentBuildID)
    else {
      // A pre-handoff legacy Agent does not expose a parseable build identity;
      // treat it as older, while still requiring its idle health before the
      // verified fallback ever stops it.
      return true
    }
    return comparison == .orderedDescending
  }

  private func compareBuildIDs(_ left: String, _ right: String) -> ComparisonResult? {
    func identity(_ buildID: String) -> (version: [Int], prerelease: String?, build: [Int])? {
      let parts = buildID.split(separator: "+", maxSplits: 1, omittingEmptySubsequences: false)
      guard parts.count == 2 else { return nil }
      let versionParts = parts[0].split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
      let version = versionParts[0].split(separator: ".").compactMap { Int($0) }
      let build = parts[1].split(separator: ".").compactMap { Int($0) }
      guard version.count == 3, build.count == parts[1].split(separator: ".").count,
        !build.isEmpty
      else { return nil }
      let prerelease = versionParts.count == 2 ? String(versionParts[1]) : nil
      return (version, prerelease, build)
    }
    func compareNumbers(_ first: [Int], _ second: [Int]) -> ComparisonResult {
      for index in 0..<max(first.count, second.count) {
        let difference = (first.indices.contains(index) ? first[index] : 0)
          - (second.indices.contains(index) ? second[index] : 0)
        if difference < 0 { return .orderedAscending }
        if difference > 0 { return .orderedDescending }
      }
      return .orderedSame
    }
    guard let first = identity(left), let second = identity(right) else { return nil }
    let version = compareNumbers(first.version, second.version)
    if version != .orderedSame { return version }
    if first.prerelease != second.prerelease {
      if first.prerelease == nil { return .orderedDescending }
      if second.prerelease == nil { return .orderedAscending }
      return first.prerelease!.compare(second.prerelease!)
    }
    return compareNumbers(first.build, second.build)
  }

  // MARK: Bringing a stopped agent back (rules: packaging/MenuBar/AgentRestart.swift)

  /// Quietly starts the agent again after a pause, or — when a restart cannot help — says why
  /// Soty cannot work.
  private func recoverAgent(
    after failure: AgentRestartPolicy.Failure, _ message: Phrase, details: String
  ) {
    guard !isTerminating, agentRestartTimer == nil else { return }
    guard
      let pause = restartPolicy.pause(
        after: failure, at: ProcessInfo.processInfo.systemUptime,
        unattended: startReason == "login")
    else {
      showFailure(message, details: details)
      return
    }
    // Alive but never ready: it holds the port, so it has to go before another can start.
    if let unready = process, unready.isRunning { stopUnreadyAgent(unready) }
    launcherLogger.error(
      "\(message.logged, privacy: .public) Restart \(self.restartPolicy.attempts, privacy: .public) in \(pause, privacy: .public) s. \(details, privacy: .private)"
    )
    // Common modes: a menu or an alert left open must not hold the restart back.
    let timer = Timer(timeInterval: pause, repeats: false) { [weak self] _ in
      self?.restartAgentNow()
    }
    RunLoop.main.add(timer, forMode: .common)
    agentRestartTimer = timer
  }

  private func restartAgentNow() {
    cancelAgentRestart()
    // A new build taking over starts its own agent; if it does not, checkInstalledBuild
    // tries it again. An unready agent still on its way out brings the restart when it ends.
    guard !isTerminating, !restartingIntoInstalledBuild, process == nil else { return }
    restartingAgent = true
    stderrText = ""
    portWaitAttempts = 0
    startAgentWhenPortIsFree()
  }

  /// Somebody is waiting now: do not sit out the rest of a restart pause.
  private func endRestartPause() {
    if agentRestartTimer != nil { restartAgentNow() }
  }

  private func cancelAgentRestart() {
    agentRestartTimer?.invalidate()
    agentRestartTimer = nil
  }

  private func stopUnreadyAgent(_ unready: Process) {
    unready.terminate()
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) {
      if unready.isRunning { _ = Darwin.kill(unready.processIdentifier, SIGKILL) }
    }
  }

  private func spawnAgent() {
    if process?.isRunning == true {
      // Two waits can end at the same moment (the port, a restart, the updater). The agent
      // that is already there is the one to wait for.
      if !agentReady { beginReadinessChecks() }
      return
    }
    nativeStartupAttempt = UUID()
    let startupAttempt = nativeStartupAttempt
    recordNativeStartup(.boot, .begin, startupAttempt)
    agentReady = false
    let resources = Bundle.main.resourceURL!
    let executable = resources.appendingPathComponent("runtime/node")
    let ffmpeg = resources.appendingPathComponent("runtime/bin/ffmpeg")
    let ffprobe = resources.appendingPathComponent("runtime/bin/ffprobe")
    let agentDirectory = resources.appendingPathComponent("agent")
    let entry = agentDirectory.appendingPathComponent("dist/index.js")
    guard
      [executable, ffmpeg, ffprobe].allSatisfy({
        FileManager.default.isExecutableFile(atPath: $0.path)
      })
    else {
      recordNativeStartup(.runtime_check, FileManager.default.isExecutableFile(atPath: executable.path) ? .runtimeMissing : .nodeMissing, startupAttempt)
      recoverAgent(
        after: .filesMissing, .runtimeMissing, details: say(.runtimeMissingAdvice)
      )
      return
    }
    if restartingAgent { nativeUpdates?.agentWillRestart() }
    // The copy this one asked to leave took that for a person's «Quit»: its work goes on here.
    if replacedRunningCopy { try? FileManager.default.removeItem(at: quitMark) }
    replacedRunningCopy = false
    let child = Process()
    let output = Pipe()
    child.executableURL = executable
    child.arguments = [entry.path]
    child.currentDirectoryURL = agentDirectory
    child.standardOutput = output
    child.standardError = output
    var packagedEnvironment = [
      "PACKAGED_APP": "1",
      // Disabled channels cannot inherit another launcher's updater authority.
      "AGENT_NATIVE_UPDATES": "0",
      "AGENT_NATIVE_UPDATE_STARTUP_FAILED": "0",
      "AGENT_NATIVE_STARTUP_ID": startupAttempt.uuidString.lowercased(),
      "NO_OPEN": "1",
      // Release channel and application environment are distinct at build time,
      // but every packaged channel must supply its runtime environment explicitly.
      // Without this, a beta bundle falls back to production defaults. There are only these
      // two environments: Soty Dev is a development channel with the production identity,
      // and the agent refuses to start on any other word.
      "SOTY_ENVIRONMENT": releaseChannel == "beta" ? "beta" : "production",
      "AGENT_PORT": String(agentPort),
      "AGENT_SUPPORT_DIRECTORY_NAME": effectiveSupportDirectoryName,
      "PUBLIC_SITE_ORIGIN": "__PUBLIC_SITE_ORIGIN__",
      "AGENT_VERSION": expectedVersion,
      "AGENT_BUILD_NUMBER": expectedBuildNumber,
      "AGENT_BUILD_ID": expectedBuildID,
      "AGENT_RELEASE_CHANNEL": releaseChannel,
      "AGENT_SOURCE_REVISION": sourceRevision,
      "AGENT_LAUNCHER_PID": String(ProcessInfo.processInfo.processIdentifier),
      "AGENT_INSTALLED_RELEASE_PATH": resources.appendingPathComponent("release.json").path,
      "AGENT_NATIVE_TOKEN": nativeToken,
      "AGENT_ENTITLEMENT_PUBLIC_KEY": "__AGENT_ENTITLEMENT_PUBLIC_KEY__",
      // This launcher serves «Open Soty at Login» (packaging/MenuBar/LoginItem.swift) and says
      // how it was started: login, manual or update, and restart for an agent that replaces
      // one that stopped by itself (packages/shared/src/login-item.ts).
      "AGENT_LOGIN_ITEM": loginItem == nil ? "0" : "1",
      "AGENT_INTERFACE_LANGUAGE": "1",
      "AGENT_SYSTEM_LANGUAGE": InterfaceLanguage.ofSystem().rawValue,
      "AGENT_SPACE_FOLDER": spaceFolders == nil ? "0" : "1",
      "AGENT_START_REASON": restartingAgent ? "restart" : startReason,
    ]
    if let updater = nativeUpdates {
      packagedEnvironment["AGENT_NATIVE_UPDATES"] = "1"
      packagedEnvironment["AGENT_NATIVE_UPDATE_SOCKET"] = updater.socketPath
      packagedEnvironment["AGENT_NATIVE_UPDATE_STATE"] = updater.directory.path
      packagedEnvironment["AGENT_NATIVE_UPDATE_TOKEN"] = updater.token
      packagedEnvironment["AGENT_NATIVE_UPDATE_BUNDLE"] = Bundle.main.bundleURL.path
    }
    if nativeUpdateStartupFailed { packagedEnvironment["AGENT_NATIVE_UPDATE_STARTUP_FAILED"] = "1" }
    if let updateHandoffToken {
      packagedEnvironment["AGENT_UPDATE_HANDOFF_TOKEN"] = updateHandoffToken
    }
    child.environment = ProcessInfo.processInfo.environment.merging(packagedEnvironment) {
      _, packaged in packaged
    }
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty {
        // The agent is gone. Left in place, this is called without pause for as long as the
        // process object lives, which the start-failure alert makes minutes or days.
        handle.readabilityHandler = nil
        return
      }
      guard let text = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async {
        self?.stderrText = String(((self?.stderrText ?? "") + text).suffix(12_000))
      }
    }
    child.terminationHandler = { [weak self] finished in
      DispatchQueue.main.async {
        guard let self, !self.isTerminating else { return }
        if !self.agentReady { recordNativeStartup(.terminal, .exited, startupAttempt) }
        self.agentReady = false
        self.stopBusyMonitoring()
        self.readinessTimer?.invalidate()
        self.process = nil
        let status = finished.terminationStatus
        let group = self.agentGroup
        self.agentGroup = nil
        if status != updateHandoffExitStatus { group?.stopLeftovers() }
        if let updater = self.nativeUpdates, updater.awaitingAgentExit {
          updater.agentDidExit(status)
          // Sparkle must retain this host until its replacement handoff. An agent that died
          // instead of handing over ends the attempt, and is brought back like any other.
          if status == updateHandoffExitStatus { return }
        }
        self.nativeUpdates?.agentDidExit(status)
        if status == updateHandoffExitStatus, let updater = self.nativeUpdates,
          updater.releasedWithoutHandoff {
          // The agent left for a native update that ended (proven) without a handoff — Sparkle
          // failed in the same instant. Bring the agent back instead of quitting Soty.
          self.startAgentWhenPortIsFree()
          return
        }
        if status == updateHandoffExitStatus {
          // The Agent accepted a coordinated update drain. When this app was
          // updated in place, reopen the new payload; when a newer launcher is
          // already waiting, simply release our lock for it.
          if self.installedReleaseAwaitingActivation() != nil {
            self.restartIntoInstalledBuild()
          } else {
            NSApp.terminate(nil)
          }
          return
        }
        if self.portIsOccupied() {
          // Another copy owns the port: wait for it to go, do not run against it.
          self.restartingAgent = true
          self.waitForPortToBecomeAvailable()
          return
        }
        self.recoverAgent(
          after: .stopped, .agentExited(Int(status)),
          details: self.stderrText
        )
      }
    }
    do {
      recordNativeStartup(.spawn, .begin, startupAttempt)
      try child.run()
      process = child
      agentGroup = AgentProcessGroup(leader: child.processIdentifier)
      nativeUpdates?.agentPid = child.processIdentifier
      beginReadinessChecks()
    } catch {
      recordNativeStartup(.spawn, nativeStartupFailureCode(error), startupAttempt)
      recoverAgent(
        after: .stopped, .agentNotStarted,
        details: error.localizedDescription)
    }
  }

  private func beginReadinessChecks() {
    readinessAttempts = 0
    scheduleReadinessChecks(every: 0.25)
    checkReadiness()
  }

  private func scheduleReadinessChecks(every interval: TimeInterval) {
    readinessTimer?.invalidate()
    readinessTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) {
      [weak self] _ in self?.checkReadiness()
    }
  }

  private func checkReadiness() {
    readinessAttempts += 1
    let startupAttempt = nativeStartupAttempt
    probeHealth(timeout: 1) { [weak self] health in
      guard let self, !self.isTerminating, self.nativeStartupAttempt == startupAttempt else { return }
      let answered = health.map {
        self.matchesExpectedBuild($0) && self.process?.isRunning == true
          && $0.nativeStartupId.flatMap(UUID.init(uuidString:)) == startupAttempt
      } == true
      if answered { self.openInterfaceIfAsked() }
      if answered, let health, health.ready {
        self.readinessTimer?.invalidate()
        recordNativeStartup(.readiness, .ready, startupAttempt)
        self.agentReady = true
        self.restartPolicy.becameReady(at: ProcessInfo.processInfo.systemUptime)
        self.restartingAgent = false
        self.beginBusyMonitoring()
        self.flushFinderActions()
        self.openSiteOnFirstLaunch()
        self.scheduleFinderIntegrationOffer()
      } else if answered, self.restartingAgent {
        // It works, only ffmpeg did not answer its probe yet. The agent asks again every 10 s
        // and its page says what is wrong; killing it every 5 min would help nobody.
        if self.readinessAttempts == 120 { self.scheduleReadinessChecks(every: 3) }
        self.readinessAttempts = min(self.readinessAttempts, 120)
      } else if let health, !self.matchesExpectedBuild(health) {
        self.readinessTimer?.invalidate()
        if self.shouldReplaceWithExpectedBuild(health) {
          self.waitForPreviousAgent(health)
        } else {
          NSApp.terminate(nil)
        }
      } else if self.readinessAttempts >= (self.process?.isRunning == true ? 1200 : 60) {
        // 15 s was too short for an agent that is alive and still starting: under Rosetta its
        // first listen came after ~23 s, the modal «could not start» blocked the main thread,
        // and with it the native update bridge (1.7.0 qualification). A living agent gets
        // 5 min — longer than the native 2 min target-readiness deadline, which then records
        // the slow target first and lets it still prove itself late.
        self.readinessTimer?.invalidate()
        // The port may well be held by this very agent, and it is no other session to wait for.
        if self.process?.isRunning != true, self.portIsOccupied() {
          self.waitForPortToBecomeAvailable()
        } else {
          self.recoverAgent(
            after: .notReady, .agentNotReady, details: self.stderrText)
        }
      }
    }
  }

  private func beginInstalledBuildMonitoring() {
    updateMonitorTimer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
      self?.checkInstalledBuild()
      self?.pollLanguage()
      // Here and not as the menu opens: a row must not come under the pointer.
      self?.folderMenu?.refresh()
      // The same tick applies a choice made on the page and notices one made in System
      // Settings. Only the copy holding the instance lock speaks for this Mac.
      if let self, self.lockFD >= 0, !self.isTerminating { self.loginItem?.poll() }
    }
  }

  private func checkInstalledBuild() {
    guard !isTerminating, !restartingIntoInstalledBuild,
      installedReleaseAwaitingActivation() != nil
    else { return }
    installedUpdatePending = true

    probeHealth(timeout: 1) { [weak self] health in
      guard let self, !self.isTerminating, !self.restartingIntoInstalledBuild else { return }
      if health == nil || health?.busy == false {
        self.restartIntoInstalledBuild()
      } else {
        self.showUpdateStatus(
          .updateAfterTask,
          canRestartNow: true
        )
      }
    }
  }

  private func installedReleaseAwaitingActivation() -> InstalledRelease? {
    guard
      let releaseURL = Bundle.main.resourceURL?.appendingPathComponent("release.json"),
      let data = try? Data(contentsOf: releaseURL),
      let installed = try? JSONDecoder().decode(InstalledRelease.self, from: data),
      installed.buildId != expectedBuildID || installed.sourceRevision != sourceRevision
    else { return nil }
    return installed
  }

  private func restartIntoInstalledBuild() {
    guard !restartingIntoInstalledBuild else { return }
    restartingIntoInstalledBuild = true
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.createsNewApplicationInstance = true
    configuration.environment = ProcessInfo.processInfo.environment.merging([
      "AGENT_UPDATE_HANDOFF": "1"
    ]) { _, handoff in handoff }
    NSWorkspace.shared.openApplication(
      at: Bundle.main.bundleURL,
      configuration: configuration
    ) { [weak self] _, error in
      DispatchQueue.main.async {
        guard let self else { return }
        if let error {
          self.restartingIntoInstalledBuild = false
          self.installedUpdatePending = true
          self.showUpdateStatus(
            .updateFailed,
            canRestartNow: true
          )
          launcherLogger.error("Could not restart installed update: \(error.localizedDescription, privacy: .public)")
        } else {
          NSApp.terminate(nil)
        }
      }
    }
  }

  // The packaged web interface and Agent are built from the same contract. Opening the
  // loopback copy makes UI/Agent updates atomic and also avoids browser private-network rules.
  @objc private func openInterface() {
    openInterfaceWhenAnswered = true
    // A previous session that is still finishing its work serves the page too.
    if agentReady || waitingForPreviousAgent { openInterfaceIfAsked() } else { endRestartPause() }
  }

  /// Once something answers on the port; before that the browser would only show an error.
  private func openInterfaceIfAsked() {
    guard openInterfaceWhenAnswered else { return }
    openInterfaceWhenAnswered = false
    NSWorkspace.shared.open(agentBaseURL.appendingPathComponent("local"))
  }

  @objc func performFinderAction(
    _ pasteboard: NSPasteboard,
    userData: String?,
    error: AutoreleasingUnsafeMutablePointer<NSString?>
  ) {
    launcherLogger.notice("Received Finder action service request")
    guard
      let raw = pasteboard.string(forType: finderActionPasteboardType),
      let data = raw.data(using: .utf8),
      let payload = try? JSONDecoder().decode(FinderActionPayload.self, from: data),
      finderActionKinds.contains(payload.kind),
      // A format belongs to image conversion only; any other kind must not carry one.
      payload.kind == "image-conversion"
        ? ["png", "jpeg", "webp"].contains(payload.format ?? "")
        : payload.format == nil,
      !payload.paths.isEmpty,
      payload.paths.count <= 100,
      payload.paths.allSatisfy({ path in
        path.utf8.count <= 4_096 && path.first == "/" && !path.contains("\0")
      })
    else {
      launcherLogger.error("Rejected invalid Finder action service request")
      error.pointee = say(.finderInvalidRequest) as NSString
      return
    }
    launcherLogger.notice(
      "Accepted Finder action payload: kind=\(payload.kind, privacy: .public), format=\(payload.format ?? "-", privacy: .public), itemCount=\(payload.paths.count, privacy: .public)"
    )
    clearFinderActionFailure()
    pendingFinderActions.append(payload)
    if agentReady { flushFinderActions() } else { endRestartPause() }
  }

  private func flushFinderActions() {
    guard agentReady, !pendingFinderActions.isEmpty else { return }
    let actions = pendingFinderActions
    pendingFinderActions.removeAll()
    for action in actions { sendFinderAction(action) }
  }

  private func nativeFinderRequest(
    _ path: String,
    method: String,
    timeout: TimeInterval
  ) -> URLRequest {
    var request = URLRequest(url: agentBaseURL.appendingPathComponent(path))
    request.httpMethod = method
    request.timeoutInterval = timeout
    request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    if method == "POST" {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    request.setValue(nativeToken, forHTTPHeaderField: "X-Wishly-Native-Token")
    return request
  }

  private func sendFinderAction(_ action: FinderActionPayload) {
    var request = nativeFinderRequest("native/actions", method: "POST", timeout: finderActionTimeout)
    request.httpBody = try? JSONEncoder().encode(action)
    let sentAt = Date().timeIntervalSince1970 * 1_000
    URLSession.shared.dataTask(with: request) { [weak self] data, response, requestError in
      let status = (response as? HTTPURLResponse)?.statusCode
      let accepted =
        requestError == nil && status == 202
        ? data.flatMap { try? JSONDecoder().decode(FinderActionAccepted.self, from: $0) }
        : nil
      let signInNeeded = requestError == nil ? entitlementRefusal(status: status, body: data) : nil
      DispatchQueue.main.async {
        guard let self else { return }
        if let signInNeeded {
          // Nothing was started, so the widget stays closed; Soty's window is where the
          // person signs in.
          launcherLogger.notice(
            "Finder action needs a sign-in: kind=\(action.kind, privacy: .public), reason=\(signInNeeded.reason ?? "-", privacy: .public)"
          )
          self.showSignInNeeded(reason: signInNeeded.reason)
          return
        }
        if let accepted, !accepted.items.isEmpty {
          launcherLogger.notice(
            "Local engine accepted Finder action: kind=\(action.kind, privacy: .public), items=\(accepted.items.count, privacy: .public)"
          )
          self.finderPollUsesLegacyFeed = false
          self.trackFinderItems(accepted.items)
          self.activityPicture.empty = false
          // The person just asked for work from Finder: show where it goes, without
          // taking the keyboard from the app in front.
          self.widget.show(fromIcon: false)
          return
        }
        // An Agent from before /native/actions can still be running while Soty updates.
        // It knows only image conversion, so that one kind goes the old way.
        if requestError == nil, status == 404, action.kind == "image-conversion" {
          launcherLogger.notice("Agent has no /native/actions; using the legacy image route")
          self.sendLegacyImageConversion(action)
          return
        }
        if finderAnswerWasLost(requestError) {
          launcherLogger.notice(
            "No answer to Finder action yet, reading the feed: kind=\(action.kind, privacy: .public)"
          )
          self.activityPicture.empty = false
          self.widget.show(fromIcon: false)
          self.confirmFinderAction(action, sentAt: sentAt, attempt: 1)
          return
        }
        launcherLogger.error(
          "Local engine rejected Finder action: kind=\(action.kind, privacy: .public), status=\(status ?? -1, privacy: .public), networkError=\(requestError != nil, privacy: .public)"
        )
        self.showFinderActionFailure(
          finderRejectionMessage(kind: action.kind, status: requestError == nil ? status : nil)
        )
      }
    }.resume()
  }

  /// Looks in the activity feed for the files of a request whose answer was lost. Only when
  /// they never turn up there is the request reported as not handed over.
  private func confirmFinderAction(_ action: FinderActionPayload, sentAt: Double, attempt: Int) {
    let request = nativeFinderRequest("native/activity", method: "GET", timeout: 5)
    URLSession.shared.dataTask(with: request) { [weak self] data, response, requestError in
      let ok = requestError == nil && (response as? HTTPURLResponse)?.statusCode == 200
      let snapshot = ok ? data.flatMap { decodeFinderActivity($0, legacy: false) } : nil
      DispatchQueue.main.async {
        guard let self else { return }
        let paths = Set(action.paths)
        // Still going, or entered after this request left: an older finished run of the same
        // file is not an answer. (A second request for a running file joins its item.)
        let found = (snapshot?.items ?? []).filter { item in
          item.kind == action.kind && paths.contains(item.inputPath ?? "")
            && (item.status == "queued" || item.status == "processing"
              || (item.createdAt ?? 0) >= sentAt - 1_000)
        }
        if let snapshot, !found.isEmpty {
          launcherLogger.notice(
            "Finder action found in the feed: kind=\(action.kind, privacy: .public), items=\(found.count, privacy: .public)"
          )
          self.finderPollUsesLegacyFeed = false
          self.trackFinderItems(
            found.map { FinderActionAcceptedItem(id: $0.id, status: $0.status) })
          self.applyActivityPicture(snapshot)
          return
        }
        guard attempt < finderConfirmAttempts else {
          launcherLogger.error(
            "Finder action never reached the feed: kind=\(action.kind, privacy: .public)")
          self.showFinderActionFailure(finderRejectionMessage(kind: action.kind, status: nil))
          return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
          self?.confirmFinderAction(action, sentAt: sentAt, attempt: attempt + 1)
        }
      }
    }.resume()
  }

  private func sendLegacyImageConversion(_ action: FinderActionPayload) {
    var request = nativeFinderRequest(
      "native/media-actions/images/convert", method: "POST", timeout: finderActionTimeout)
    request.httpBody = try? JSONEncoder().encode(action)
    URLSession.shared.dataTask(with: request) { [weak self] data, response, requestError in
      let status = (response as? HTTPURLResponse)?.statusCode
      let accepted =
        requestError == nil && status == 202
        ? data.flatMap { try? JSONDecoder().decode(LegacyFinderActionResponse.self, from: $0) }
        : nil
      DispatchQueue.main.async {
        guard let self else { return }
        guard let accepted, !accepted.jobs.isEmpty else {
          launcherLogger.error(
            "Legacy image route rejected Finder action: status=\(status ?? -1, privacy: .public), networkError=\(requestError != nil, privacy: .public)"
          )
          self.showFinderActionFailure(
            finderRejectionMessage(kind: action.kind, status: requestError == nil ? status : nil)
          )
          return
        }
        self.finderPollUsesLegacyFeed = true
        self.trackFinderItems(accepted.jobs)
      }
    }.resume()
  }

  private func trackFinderItems(_ items: [FinderActionAcceptedItem]) {
    for item in items {
      if item.status == "failed" {
        showFinderActionFailure(.finderFileNotStarted)
      } else if item.status == "queued" || item.status == "processing" {
        if pendingFinderJobIDs.isEmpty { finderPollStalls = 0 }
        pendingFinderJobIDs.insert(item.id)
      }
    }
    scheduleFinderActionsPoll()
  }

  private func scheduleFinderActionsPoll() {
    guard !finderPollScheduled, !finderPollInFlight, !pendingFinderJobIDs.isEmpty else { return }
    finderPollScheduled = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      guard let self else { return }
      self.finderPollScheduled = false
      self.pollFinderActions()
    }
  }

  private func pollFinderActions() {
    guard !finderPollInFlight, !pendingFinderJobIDs.isEmpty else { return }
    guard finderPollStalls < finderPollStallLimit else {
      pendingFinderJobIDs.removeAll()
      finderPendingSnapshot.removeAll()
      finderMissingPolls.removeAll()
      showFinderActionFailure(.finderStalled)
      return
    }
    let legacy = finderPollUsesLegacyFeed
    let request = nativeFinderRequest(
      legacy ? "native/media-actions" : "native/activity", method: "GET", timeout: 3)
    finderPollInFlight = true
    URLSession.shared.dataTask(with: request) { [weak self] data, response, requestError in
      let status = (response as? HTTPURLResponse)?.statusCode
      let ok = requestError == nil && status == 200
      let snapshot = ok ? data.flatMap { decodeFinderActivity($0, legacy: legacy) } : nil
      DispatchQueue.main.async {
        guard let self else { return }
        self.finderPollInFlight = false
        if let snapshot { self.applyActivityPicture(snapshot) }
        guard !self.pendingFinderJobIDs.isEmpty else { return }
        if !legacy, requestError == nil, status == 404 {
          // The Agent answering is older than the activity feed (an update in flight).
          self.finderPollUsesLegacyFeed = true
        } else if let snapshot {
          self.applyFinderActivity(snapshot.items)
        } else {
          self.finderPollStalls += 1
        }
        self.scheduleFinderActionsPoll()
      }
    }.resume()
  }

  /// The codes of the agent's three queues, as `/native/actions` gives them; the rest say nothing.
  private func finderFailureReason(_ code: String?) -> Phrase? {
    switch code {
    case "PERMISSION_DENIED": return .finderNoPermission
    case "INPUT_UNAVAILABLE", "SOURCE_NOT_FOUND": return .finderFileGone
    case "UNSUPPORTED_MEDIA", "UNSUPPORTED_CODEC": return .finderNotSupported
    case "DESTINATION_NOT_WRITABLE": return .finderCannotSave
    case "DISK_FULL": return .finderDiskFull
    case "MODEL_MISSING": return .finderModelMissing
    case "ANIMATED_IMAGE_UNSUPPORTED": return .finderAnimated
    case "IMAGE_TOO_LARGE": return .finderTooLarge
    default: return nil
    }
  }

  private func applyFinderActivity(_ items: [FinderActivityItem]) {
    let itemsByID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    var moved = false
    for id in pendingFinderJobIDs {
      guard let item = itemsByID[id] else {
        // An id that stays out of the feed is gone for good (the Agent restarted or the
        // feed was cleared): stop waiting for it instead of polling until the stall limit.
        let missing = (finderMissingPolls[id] ?? 0) + 1
        finderMissingPolls[id] = missing
        if missing >= finderMissingPollLimit {
          launcherLogger.notice("Finder action left the activity feed before finishing")
          forgetFinderItem(id)
          moved = true
        }
        continue
      }
      finderMissingPolls[id] = nil
      switch item.status {
      case "completed", "skipped", "cancelled":
        forgetFinderItem(id)
        moved = true
      case "failed":
        forgetFinderItem(id)
        moved = true
        // The agent's own words are English and technical: they are for the journal.
        launcherLogger.error(
          "Finder action failed: code=\(item.errorCode ?? "-", privacy: .public), error=\(item.error ?? "-", privacy: .private)"
        )
        showFinderActionFailure(
          item.name.map { .finderFileFailed($0) } ?? .finderSomethingFailed,
          reason: finderFailureReason(item.errorCode),
          fromFeed: !finderPollUsesLegacyFeed)
      default:
        let fingerprint = "\(item.status):\(item.progress ?? -1)"
        // Waiting in the queue is not a stall: one whisper run per machine can hold
        // a transcription back for as long as the run ahead of it takes.
        if finderPendingSnapshot[id] != fingerprint || item.status == "queued" {
          moved = true
        }
        finderPendingSnapshot[id] = fingerprint
      }
    }
    finderPollStalls = moved ? 0 : finderPollStalls + 1
  }

  private func forgetFinderItem(_ id: String) {
    pendingFinderJobIDs.remove(id)
    finderPendingSnapshot[id] = nil
    finderMissingPolls[id] = nil
  }

  /// Menu-bar feedback. `/health` says whether any tool is working (one `busy` flag, no
  /// measure of how much); `/native/activity` says what Finder-started work is doing.
  /// The icon is drawn from both, and says «offline» when the Agent stops answering.
  private func beginBusyMonitoring() {
    guard busyPollTimer == nil else { return }
    healthMisses = 0
    agentOffline = false
    // Runs once per Agent that became ready. A new Agent has a new session; a widget page
    // kept from the old one would be refused.
    widget.agentSessionChanged()
    scheduleBusyPoll()
    checkBusyState()
  }

  /// Polls quickly while a tool is working, slowly while nothing is.
  ///
  /// Idle is the overwhelmingly common case and every poll costs the agent a health
  /// snapshot, so paying that once a second forever — to learn a boolean that has not
  /// changed since launch — is waste the user pays for in battery.
  private func scheduleBusyPoll() {
    busyPollTimer?.invalidate()
    let timer = Timer(timeInterval: agentBusy ? 1 : 3, repeats: true) { [weak self] _ in
      self?.checkBusyState()
    }
    timer.tolerance = 0.2
    // .common keeps the poll running while a menu is open.
    RunLoop.main.add(timer, forMode: .common)
    busyPollTimer = timer
  }

  private func stopBusyMonitoring() {
    busyPollTimer?.invalidate()
    busyPollTimer = nil
    agentBusy = false
    // The Agent process is gone; until a new one answers, nothing is being done.
    agentOffline = !isTerminating
    activityPicture = FinderActivityPicture()
    refreshStatusIcon()
  }

  private func checkBusyState() {
    guard !isTerminating, agentReady, !busyPollInFlight else { return }
    busyPollInFlight = true
    // Two seconds, not less: a machine busy with whisper and ffmpeg can be slow to answer,
    // and a slow answer must not read as «offline».
    probeHealth(timeout: 2) { [weak self] health in
      guard let self else { return }
      self.busyPollInFlight = false
      guard !self.isTerminating, self.agentReady else { return }
      if let health {
        self.healthMisses = 0
        self.agentOffline = false
        self.setAgentBusy(health.busy == true)
        self.refreshActivityIfNeeded()
      } else {
        self.healthMisses += 1
        if self.healthMisses >= 2 {
          self.agentOffline = true
          self.setAgentBusy(false)
        }
      }
      self.refreshStatusIcon()
    }
  }

  private func setAgentBusy(_ busy: Bool) {
    guard busy != agentBusy else { return }
    agentBusy = busy
    // The poll rate follows the state it is polling for.
    if busyPollTimer != nil { scheduleBusyPoll() }
  }

  /// The Finder poll already reads the feed every 0.5 s while it waits for items. Between
  /// those, the feed is read only when it can have changed: work is running, or it still
  /// holds items (a failure the widget has not cleared yet keeps the red dot).
  private func refreshActivityIfNeeded() {
    guard pendingFinderJobIDs.isEmpty, !activityPollInFlight,
      agentBusy || !activityPicture.empty
    else { return }
    activityPollInFlight = true
    let request = nativeFinderRequest("native/activity", method: "GET", timeout: 2)
    URLSession.shared.dataTask(with: request) { [weak self] data, response, requestError in
      let ok = requestError == nil && (response as? HTTPURLResponse)?.statusCode == 200
      let snapshot = ok ? data.flatMap { decodeFinderActivity($0, legacy: false) } : nil
      DispatchQueue.main.async {
        guard let self else { return }
        self.activityPollInFlight = false
        if let snapshot { self.applyActivityPicture(snapshot) }
      }
    }.resume()
  }

  private func applyActivityPicture(_ snapshot: FinderActivityResponse) {
    activityPicture = FinderActivityPicture(items: snapshot.items, summary: snapshot.summary)
    // A failure the feed reported goes when the feed no longer holds it (cleared or retried).
    if lastFinderFailure != nil, lastFinderFailureFromFeed, !activityPicture.failed {
      clearFinderActionFailure()
    } else {
      refreshStatusIcon()
    }
  }

  /// The state the icon shows, from everything the launcher knows.
  ///
  /// `/health` has no load measure, only `busy`. Light, medium and heavy are therefore
  /// counted: the work Soty is known to have on its hands is the Finder items waiting in
  /// the feed plus one for whatever made the Agent busy. One is light, two or three
  /// medium, four or more heavy. A Finder item being processed shows its task and the
  /// batch progress instead of the comet.
  private func currentIconState() -> ObidokState {
    var state = ObidokState()
    state.error = lastFinderFailure != nil || activityPicture.failed
    if agentOffline {
      state.offline = true
      return state
    }
    if let current = activityPicture.current {
      state.kind = .task(obidokTask(forActivityKind: current.kind))
      state.progress = Int(min(max(activityPicture.progress, 0), 100).rounded(.down))
    } else if agentBusy || activityPicture.queued > 0 {
      let units = activityPicture.queued + (agentBusy ? 1 : 0)
      state.kind = .load(units >= 4 ? 3 : units >= 2 ? 2 : 1)
    }
    return state
  }

  private func refreshStatusIcon() {
    statusIcon?.show(currentIconState())
  }

  private func clearFinderActionFailure() {
    lastFinderFailure = nil
    lastFinderFailureReason = nil
    lastFinderFailureFromFeed = false
    lastFinderFailureHeadline = nil
    refreshStatusIcon()
    finderStatusItem?.isHidden = true
  }

  /// The red dot on the icon, and the menu item that tells what happened.
  private func showFinderActionFailure(
    _ details: Phrase, reason: Phrase? = nil, fromFeed: Bool = false, headline: Phrase? = nil
  ) {
    lastFinderFailure = details
    lastFinderFailureReason = reason
    lastFinderFailureFromFeed = fromFeed
    lastFinderFailureHeadline = headline
    if fromFeed { activityPicture.failed = true }
    refreshStatusIcon()
    finderStatusItem?.title = say(headline ?? .finderFailedDetails)
    finderStatusItem?.isHidden = false
    NSApp.requestUserAttention(.informationalRequest)
  }

  /// 403 ENTITLEMENT_REQUIRED: one short sentence where Finder failures are told, and
  /// Soty's own window, the way «Open Soty» opens it, so the person can sign in.
  private func showSignInNeeded(reason: String?) {
    let message = signInMessage(reason: reason)
    showFinderActionFailure(message, headline: message)
    let now = Date()
    if let last = lastSignInPromptAt, now.timeIntervalSince(last) < 10 { return }
    lastSignInPromptAt = now
    openInterface()
  }

  @objc private func showFinderFailureDetails() {
    guard let lastFinderFailure else { return }
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = say(lastFinderFailureHeadline ?? .finderFailed)
    alert.informativeText =
      lastFinderFailureHeadline == nil
      ? [lastFinderFailure, lastFinderFailureReason].compactMap { $0.map(say) }.joined(separator: "\n\n")
      : ""
    alert.addButton(withTitle: say(.ok))
    alert.runModal()
    clearFinderActionFailure()
  }

  private func updateFinderIntegrationItem() {
    finderIntegrationItem?.title = say(
      FIFinderSyncController.isExtensionEnabled ? .finderSettings : .finderEnable)
  }

  @objc private func manageFinderIntegration() {
    FIFinderSyncController.showExtensionManagementInterface()
    watchFinderExtensionEnabled()
  }

  /// After the Settings pane is opened: look every 2 s, for 2 minutes, whether the person
  /// turned the extension on, and say so in the menu item as soon as they did.
  private func watchFinderExtensionEnabled() {
    finderEnableWatchTimer?.invalidate()
    var checks = 0
    finderEnableWatchTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) {
      [weak self] timer in
      checks += 1
      self?.updateFinderIntegrationItem()
      if FIFinderSyncController.isExtensionEnabled || checks >= 60 || self?.isTerminating != false {
        timer.invalidate()
        self?.finderEnableWatchTimer = nil
      }
    }
  }

  /// Never for a fixture profile, a verification run (`NO_OPEN`), or the relaunch that
  /// finishes an update: none of those is a person starting Soty for the first time.
  private func decideFirstLaunch() -> Bool {
    guard
      let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
        .first
    else { return false }
    let environment = ProcessInfo.processInfo.environment
    return claimFirstLaunch(
      directory: root.appendingPathComponent(effectiveSupportDirectoryName, isDirectory: true),
      suppressed: effectiveSupportDirectoryName != supportDirectoryName
        || environment["NO_OPEN"] == "1"
        || environment["AGENT_UPDATE_HANDOFF"] == "1"
    )
  }

  /// Once the Agent answers, so the site that opens finds it at once instead of saying
  /// Soty is not installed for the second it takes to start.
  private func openSiteOnFirstLaunch() {
    guard openSiteWhenReady else { return }
    openSiteWhenReady = false
    let origin = firstLaunchSiteOrigin(
      built: "__PUBLIC_SITE_ORIGIN__", info: Bundle.main.infoDictionary ?? [:],
      preference: UserDefaults.standard.object(forKey: "SotyUpdateChannel"))
    guard let site = firstLaunchSiteURL(origin: origin) else { return }
    NSWorkspace.shared.open(site)
  }

  private func scheduleFinderIntegrationOffer() {
    let build = finderOfferBuildIdentifier(info: Bundle.main.infoDictionary ?? [:])
    guard
      // A fixture relaunch must not change the owner's Finder preference or open setup.
      effectiveSupportDirectoryName == supportDirectoryName,
      ProcessInfo.processInfo.environment["NO_OPEN"] != "1",
      !finderOfferDeferred,
      shouldOfferFinderExtension(
        enabled: FIFinderSyncController.isExtensionEnabled,
        offeredBuild: UserDefaults.standard.string(forKey: finderIntegrationOfferKey),
        currentBuild: build)
    else { return }
    UserDefaults.standard.set(build, forKey: finderIntegrationOfferKey)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      guard
        let self,
        !self.isTerminating,
        !FIFinderSyncController.isExtensionEnabled
      else { return }
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.alertStyle = .informational
      alert.messageText = self.say(.finderHint)
      alert.addButton(withTitle: self.say(.finderHintOpen))
      alert.addButton(withTitle: self.say(.finderHintLater))
      if alert.runModal() == .alertFirstButtonReturn {
        self.manageFinderIntegration()
      }
    }
  }

  @objc private func quit() {
    quitChosen = true
    NSApp.terminate(nil)
  }

  private func showFailure(_ message: Phrase, details: String) {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.alertStyle = .critical
    alert.messageText = say(.couldNotStart(applicationName))
    alert.informativeText = details.isEmpty ? say(message) : "\(say(message))\n\n\(details)"
    alert.addButton(withTitle: say(.quitButton))
    alert.runModal()
    NSApp.terminate(nil)
  }
}

// A write to a peer that already went away must be an error, never the end of Soty: after a
// refused macOS permission request Sparkle wrote to its departed installer and SIGPIPE killed
// the whole host, leaving the update unresolved (1.7.0 qualification, 2026-11-26).
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
