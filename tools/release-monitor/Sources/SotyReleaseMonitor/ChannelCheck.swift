import Foundation
import ReleaseStatusCore

/// Once an hour, asks whether production serves what the release channel
/// says it should — `scripts/release-preflight.mjs --only=channel --json`,
/// which only reads (the channel's state file and two GETs) — and turns an
/// answer that needs attention into a yellow note. Not more often: it touches
/// production. A check that could not run says nothing.
final class ChannelCheck {
  static let interval: TimeInterval = 60 * 60
  private var lastRun = Date.distantPast
  private var running = false
  private let queue = DispatchQueue(label: "release-monitor.channel", qos: .utility)

  /// Runs the check when it is due; `done` gets the note, or nil when all is well
  /// or the check could not run (then the previous note is kept by the caller).
  func checkIfDue(runDirectory: URL?, now: Date, done: @escaping (_ ran: Bool, _ note: Advisory?) -> Void) {
    guard ProcessInfo.processInfo.environment["SOTY_RELEASE_MONITOR_QUIET"] != "1",
      !running, now.timeIntervalSince(lastRun) >= Self.interval,
      let repository = Self.repository(near: runDirectory), let node = Self.node()
    else { return }
    running = true
    lastRun = now
    queue.async {
      let result = Self.run(node: node, repository: repository)
      DispatchQueue.main.async {
        self.running = false
        done(result.ran, result.note)
      }
    }
  }

  /// The checkout that holds the runner: `defaults write com.soty.release-monitor
  /// channelRepository <path>`, else the worktree of the run being shown
  /// (`<worktree>/release/automation/<runId>`).
  static func repository(near runDirectory: URL?) -> URL? {
    let configured = UserDefaults.standard.string(forKey: "channelRepository").map {
      URL(fileURLWithPath: ($0 as NSString).expandingTildeInPath, isDirectory: true)
    }
    let derived = runDirectory?.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    return [configured, derived].compactMap { $0 }.first {
      FileManager.default.fileExists(atPath: $0.appendingPathComponent("scripts/release-preflight.mjs").path)
    }
  }

  /// A login item starts with a bare PATH, so node is looked for where it lives.
  static func node() -> URL? {
    ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/homebrew/opt/node@22/bin/node"]
      .map { URL(fileURLWithPath: $0) }
      .first { FileManager.default.isExecutableFile(atPath: $0.path) }
  }

  static func run(node: URL, repository: URL) -> (ran: Bool, note: Advisory?) {
    let process = Process()
    process.executableURL = node
    process.arguments = ["scripts/release-preflight.mjs", "--only=channel", "--json"]
    process.currentDirectoryURL = repository
    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return (false, nil) }
    let deadline = DispatchTime.now() + 45
    DispatchQueue.global().asyncAfter(deadline: deadline) { if process.isRunning { process.terminate() } }
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    // Exit 2: the check did not happen (network, an unbuilt package). Silence.
    guard process.terminationStatus == 0,
      let line = String(decoding: data, as: UTF8.self).split(separator: "\n").last,
      let raw = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    else { return (false, nil) }
    guard raw["attention"] as? Bool == true, let message = raw["message"] as? String else { return (true, nil) }
    return (true, Advisory(code: "channel-production", reason: message, action: raw["fix"] as? String))
  }
}
