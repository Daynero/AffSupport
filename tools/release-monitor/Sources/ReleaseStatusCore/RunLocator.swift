import Foundation

/// Finds the release runs on this Mac and picks the one to show.
///
/// The runner keeps a run in `<runnerRoot>/<runId>/`, and the runner root is
/// `release/automation` of whichever checkout started it, so a release may live
/// in any worktree. The locator looks in every configured root (a path may
/// hold one `*` component) and in the pointers a runner leaves:
/// `<root>/current-release.json` `{runId}` and the machine-wide
/// `~/Library/Application Support/Soty/release-current.json` `{runDirectory}`.
/// The run shown is the one that showed a sign of life last.
public struct RunLocator {
  public var roots: [String]
  public var globalPointer: URL

  public init(roots: [String], globalPointer: URL = RunLocator.defaultGlobalPointer) {
    self.roots = roots
    self.globalPointer = globalPointer
  }

  public static var defaultGlobalPointer: URL {
    FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Application Support/Soty/release-current.json")
  }

  /// `SOTY_RELEASE_MONITOR_ROOTS` (colon-separated), then the `roots` default
  /// (`defaults write com.soty.release-monitor roots -array …`), then the
  /// places releases have been run from on this machine.
  public static func configuredRoots(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    defaults: UserDefaults = .standard
  ) -> [String] {
    if let value = environment["SOTY_RELEASE_MONITOR_ROOTS"], !value.isEmpty {
      return value.split(separator: ":").map(String.init)
    }
    if let value = defaults.stringArray(forKey: "roots"), !value.isEmpty { return value }
    return [
      "~/RiderProjects/AffSupport/release/automation",
      "/Volumes/LaCie/DevData/Soty/Worktrees/*/release/automation"
    ]
  }

  /// Every run directory (one holding `journal.ndjson` or `snapshot.json`), oldest activity first.
  public func runDirectories() -> [URL] {
    var found: [String: URL] = [:]
    let fm = FileManager.default
    for root in expandedRoots() {
      guard let names = try? fm.contentsOfDirectory(atPath: root.path) else { continue }
      for name in names where Self.looksLikeRunId(name) {
        let directory = root.appendingPathComponent(name, isDirectory: true)
        if Self.isRunDirectory(directory) { found[directory.standardizedFileURL.path] = directory }
      }
    }
    for directory in pointedDirectories() {
      found[directory.standardizedFileURL.path] = directory
    }
    return found.values.sorted { Self.activity($0) < Self.activity($1) }
  }

  /// The run to show: the one with the newest journal or heartbeat.
  public func current() -> URL? { runDirectories().last }

  func expandedRoots() -> [URL] {
    roots.flatMap { root -> [URL] in
      let path = (root as NSString).expandingTildeInPath
      guard let star = path.range(of: "/*/") else { return [URL(fileURLWithPath: path, isDirectory: true)] }
      let parent = String(path[..<star.lowerBound])
      let rest = String(path[star.upperBound...])
      let children = (try? FileManager.default.contentsOfDirectory(atPath: parent)) ?? []
      return children.sorted().map {
        URL(fileURLWithPath: parent, isDirectory: true).appendingPathComponent($0).appendingPathComponent(rest)
      }
    }
  }

  /// The run the machine-wide pointer names, if it is current: read without
  /// listing any root, so a poll touches one small file in Application Support.
  public func globalPointedDirectory(now: Date = Date()) -> URL? {
    guard let data = try? Data(contentsOf: globalPointer),
      let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any], Self.live(raw, now: now),
      let path = raw["runDirectory"] as? String
    else { return nil }
    let directory = URL(fileURLWithPath: path, isDirectory: true)
    return Self.isRunDirectory(directory) ? directory : nil
  }

  /// A finished run's pointer stays for a while with `expiresAt`; past it, there is no pointer.
  static func live(_ raw: [String: Any], now: Date) -> Bool {
    ISODate.parse(raw["expiresAt"]).map { $0 > now } ?? true
  }

  func pointedDirectories(now: Date = Date()) -> [URL] {
    var result = globalPointedDirectory(now: now).map { [$0] } ?? []
    let live = { (raw: [String: Any]) in Self.live(raw, now: now) }
    for root in expandedRoots() {
      guard let data = try? Data(contentsOf: root.appendingPathComponent("current-release.json")),
        let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any], live(raw),
        let runId = raw["runId"] as? String, Self.looksLikeRunId(runId)
      else { continue }
      let directory =
        (raw["runDirectory"] as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
        ?? root.appendingPathComponent(runId, isDirectory: true)
      if Self.isRunDirectory(directory) { result.append(directory) }
    }
    return result
  }

  /// A run refused by its preflight has a snapshot and no journal yet.
  static func isRunDirectory(_ directory: URL) -> Bool {
    ["journal.ndjson", "snapshot.json"].contains {
      FileManager.default.fileExists(atPath: directory.appendingPathComponent($0).path)
    }
  }

  static func looksLikeRunId(_ name: String) -> Bool {
    name.count == 36 && name.allSatisfy { $0.isHexDigit || $0 == "-" }
  }

  /// The newest modification among the files a live run keeps touching.
  public static func activity(_ directory: URL) -> Date {
    ["journal.ndjson", "worker-heartbeat.json", "snapshot.json"].compactMap {
      (try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent($0).path))?[.modificationDate]
        as? Date
    }.max() ?? .distantPast
  }
}
