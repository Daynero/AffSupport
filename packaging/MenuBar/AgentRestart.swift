import Darwin
import Foundation

/// When the menu-bar host brings the local agent back by itself, and when it has to say
/// that it cannot. The Windows host keeps the same rules in
/// packaging/windows/SotyAgentHost/AgentRestart.cs — change both.
///
/// The person is never asked about an agent that stopped: background work simply goes on.
/// A window is left for the one case a restart cannot help — a Soty that never came up here.
struct AgentRestartPolicy {
  enum Failure {
    /// The agent's process ended, or could not be started at all.
    case stopped
    /// Bundled files are missing. They also vanish for a moment while an update replaces them.
    case filesMissing
    /// Alive, but never ready within its whole startup budget.
    case notReady
  }

  /// Seconds before each restart in a row; the last one repeats for as long as it takes.
  static let pauses: [TimeInterval] = [1, 5, 30, 120, 300]
  /// Restarts tried before a Soty that was never ready says so.
  static let quietAttempts = 3
  /// An agent that served this long was healthy: its next stop starts the pauses over.
  static let steadyAfter: TimeInterval = 600

  /// Restarts since the agent last worked steadily.
  private(set) var attempts = 0
  private(set) var everReady = false
  private var readySince: TimeInterval?

  /// `now` is any clock that only goes forward, in seconds.
  mutating func becameReady(at now: TimeInterval) {
    everReady = true
    readySince = now
  }

  /// The pause before the next start, or nil when a restart no longer makes sense.
  /// `unattended`: started at sign-in, so nobody is waiting for a window.
  mutating func pause(after failure: Failure, at now: TimeInterval, unattended: Bool)
    -> TimeInterval?
  {
    if let readySince, now - readySince >= Self.steadyAfter { attempts = 0 }
    readySince = nil
    switch failure {
    case .stopped:
      if !everReady, !unattended, attempts >= Self.quietAttempts { return nil }
    case .filesMissing:
      if !everReady || attempts >= Self.quietAttempts { return nil }
    case .notReady:
      if !everReady, !unattended { return nil }
    }
    let pause = Self.pauses[min(attempts, Self.pauses.count - 1)]
    attempts += 1
    return pause
  }
}

/// What a killed agent leaves running. `Process` starts the agent as the leader of its own
/// process group, and every encoder, transcriber and probe it starts stays in that group. A
/// clean exit reaps them; after a crash they would go on writing the very files the next
/// agent is about to make again.
struct AgentProcessGroup {
  private let id: pid_t

  /// nil unless the process really leads a group of its own: never this host's group.
  init?(leader pid: pid_t) {
    guard pid > 1, getpgid(pid) == pid, pid != getpgrp() else { return nil }
    id = pid
  }

  /// Called once the leader has been reaped; an empty group is simply not there any more.
  func stopLeftovers() {
    _ = Darwin.kill(-id, SIGKILL)
  }
}
