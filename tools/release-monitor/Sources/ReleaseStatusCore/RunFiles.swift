import Foundation

/// One line of the runner's `journal.ndjson`, reduced to what the monitor shows.
///
/// The monitor is a reader, not a verifier: the runner and its controller
/// check the hash chain. A line that does not parse (a torn final write) is
/// skipped here rather than trusted or fatal.
public struct JournalEvent: Equatable {
  public var sequence: Int
  public var type: String
  public var timestamp: Date
  public var stepId: String?
  public var durationMs: Double?
  public var errorCode: String?
  public var errorSubject: String?
  /// `resource_wait` carries why the machine is not ready yet.
  public var waitCode: String?
  public var waitDetail: String?
  /// `payload.reason`. On `resource_wait`, `RESOURCE_WAIT_OVERRIDDEN` means the
  /// gate gave up waiting and let the step go — not a wait at all. On
  /// `attention_needed`, one sentence for the owner.
  public var reason: String?
  /// `attention_needed`: what the owner should do, one sentence.
  public var action: String?
  /// `verdict_pending`: the step after which the verdict is given.
  public var afterStepId: String?
  /// `resource_sample`: the Mac's load measured while a step ran.
  public var cpuPercent: Double?
  public var memoryPressure: String?
  /// `step_started` / `substep_*`: where the work runs (`mac` or `cloud`)
  /// and how hard it works the Mac (`high`, `medium`, `low`).
  public var whereRuns: String?
  public var load: String?
  public var substepId: String?
  /// `attention_needed`: 1 before the overnight verdict, 2 after it.
  public var phase: Int?
  /// `attention_needed.code`, `native_updates.policy`.
  public var code: String?
  /// `step_retry`: which automatic attempt comes next, of how many.
  public var attempt: Int?
  public var maxAttempts: Int?
  /// `remote_state`: the GitHub run's own one-line state.
  public var summary: String?
  /// `remote_progress`: dispatched at the start of the run, beside local steps.
  public var early: Bool
  /// `remote_progress`: picked up a run that already existed.
  public var adopted: Bool
  /// `qualification_started`: the qualification's state file and which run
  /// ("initial", or "packages" after publish).
  public var stateFile: String?
  public var run: String?
  /// `macos_scratch`: which Mac target ("macos-arm64").
  public var target: String?
  /// `macos_scratch`: `image` for the disk image; none for the app.
  public var part: String?
  /// `macos_scratch` and `macos_scratch_waiting`: room on the internal disk.
  public var freeBytes: Double? = nil
  public var neededBytes: Double? = nil
  /// Room already promised to another target's disk image.
  public var promisedBytes: Double? = nil
  /// `macos_scratch`: how long the target waited for room first.
  public var waitedMs: Double? = nil
  /// `macos_scratch_waiting`: the targets whose room it waits for.
  public var waitingFor: [String]? = nil

  public init(
    sequence: Int, type: String, timestamp: Date, stepId: String? = nil,
    durationMs: Double? = nil, errorCode: String? = nil, errorSubject: String? = nil,
    waitCode: String? = nil, waitDetail: String? = nil, reason: String? = nil, action: String? = nil, afterStepId: String? = nil, cpuPercent: Double? = nil, memoryPressure: String? = nil, whereRuns: String? = nil,
    load: String? = nil, substepId: String? = nil, phase: Int? = nil, code: String? = nil, attempt: Int? = nil,
    maxAttempts: Int? = nil, summary: String? = nil, early: Bool = false, adopted: Bool = false,
    stateFile: String? = nil, run: String? = nil, target: String? = nil, part: String? = nil
  ) {
    self.sequence = sequence
    self.type = type
    self.timestamp = timestamp
    self.stepId = stepId
    self.durationMs = durationMs
    self.errorCode = errorCode
    self.errorSubject = errorSubject
    self.waitCode = waitCode
    self.waitDetail = waitDetail
    self.reason = reason
    self.action = action
    self.afterStepId = afterStepId
    self.cpuPercent = cpuPercent
    self.memoryPressure = memoryPressure
    self.whereRuns = whereRuns
    self.load = load
    self.substepId = substepId
    self.phase = phase
    self.code = code
    self.attempt = attempt
    self.maxAttempts = maxAttempts
    self.summary = summary
    self.early = early
    self.adopted = adopted
    self.stateFile = stateFile
    self.run = run
    self.target = target
    self.part = part
  }
}

/// `snapshot.json`: the run object the runner's store writes.
public struct RunSnapshot: Equatable {
  public var runId: String
  public var version: String?
  public var targetKind: String?
  public var state: String
  public var currentStep: String?
  public var completedSteps: [String]
  public var updatedAt: Date?
  /// Why a run is blocked when no step failed: the preflight or the worker
  /// refused (`PREFLIGHT_REFUSED`, `WORKER_REFUSED`).
  public var lastErrorCode: String?
  public var lastErrorSubject: String?
  public var lastErrorFix: String?

  public init(
    runId: String, version: String? = nil, targetKind: String? = nil, state: String,
    currentStep: String? = nil, completedSteps: [String] = [], updatedAt: Date? = nil,
    lastErrorCode: String? = nil, lastErrorSubject: String? = nil, lastErrorFix: String? = nil
  ) {
    self.runId = runId
    self.version = version
    self.targetKind = targetKind
    self.state = state
    self.currentStep = currentStep
    self.completedSteps = completedSteps
    self.updatedAt = updatedAt
    self.lastErrorCode = lastErrorCode
    self.lastErrorSubject = lastErrorSubject
    self.lastErrorFix = lastErrorFix
  }
}

/// `worker-heartbeat.json`, rewritten by a live worker every 10 seconds.
public struct WorkerHeartbeat: Equatable {
  public var observedAt: Date
  public var pid: Int32?
  public init(observedAt: Date, pid: Int32? = nil) {
    self.observedAt = observedAt
    self.pid = pid
  }
}

/// A note an agent leaves beside a stopped run while it repairs it
/// (`agent-status.json`, the convention `release-panel-watch.mjs` reads).
public struct AgentNote: Equatable {
  public var message: String
  public var updatedAt: Date
  public init(message: String, updatedAt: Date) {
    self.message = message
    self.updatedAt = updatedAt
  }
}

/// `preflight.json`'s first blocking check, when the preflight said no.
public struct PreflightProblem: Equatable {
  public var message: String
  public var fix: String?
  public init(message: String, fix: String? = nil) {
    self.message = message
    self.fix = fix
  }
}

/// Everything read from one run directory at one moment.
public struct RunFiles: Equatable {
  public var directory: URL
  public var events: [JournalEvent]
  public var snapshot: RunSnapshot?
  public var heartbeat: WorkerHeartbeat?
  public var agentNote: AgentNote?
  /// `worker-exit.json`'s reason, or the last non-empty line of `worker.log`.
  public var workerExitReason: String?
  public var preflightProblem: PreflightProblem?
  /// `resources.ndjson`: the Mac's load every 30 s while the worker lives,
  /// as `resource_sample` events (the probe the resource gate uses).
  public var resourceSamples: [JournalEvent] = []
  /// The qualification's `state.json`, from the latest `qualification_started`.
  public var qualification: QualificationState?

  public init(
    directory: URL, events: [JournalEvent], snapshot: RunSnapshot? = nil,
    heartbeat: WorkerHeartbeat? = nil, agentNote: AgentNote? = nil,
    workerExitReason: String? = nil, preflightProblem: PreflightProblem? = nil,
    resourceSamples: [JournalEvent] = [], qualification: QualificationState? = nil
  ) {
    self.directory = directory
    self.events = events
    self.snapshot = snapshot
    self.heartbeat = heartbeat
    self.agentNote = agentNote
    self.workerExitReason = workerExitReason
    self.preflightProblem = preflightProblem
    self.resourceSamples = resourceSamples
    self.qualification = qualification
  }

  public var runId: String { snapshot?.runId ?? directory.lastPathComponent }

  /// The same files as they stood at `moment`: for replaying an old run.
  public func asOf(_ moment: Date) -> RunFiles {
    var copy = self
    copy.events = events.filter { $0.timestamp <= moment }
    // A snapshot and a heartbeat describe "now"; replay rebuilds both from
    // the journal instead of showing the final ones at every moment.
    copy.snapshot = snapshot.map { snap in
      var s = snap
      s.state = copy.events.contains { $0.type == "run_completed" } ? "completed" : "running"
      s.currentStep = nil
      s.completedSteps = []
      return s
    }
    // A worker heartbeats every 10 s from `worker_started` until it hands a
    // failure off or finishes; replay stands in for those heartbeats.
    let lastStart = copy.events.lastIndex { $0.type == "worker_started" }
    let alive =
      lastStart.map { start in
        !copy.events[start...].contains { ["handoff_enqueued", "run_completed"].contains($0.type) }
      } ?? false
    copy.heartbeat = alive ? WorkerHeartbeat(observedAt: moment, pid: nil) : nil
    copy.resourceSamples = resourceSamples.filter { $0.timestamp <= moment }
    copy.agentNote = nil
    copy.workerExitReason = nil
    // The state file says "now", and replay has no record of it over time.
    copy.qualification = nil
    return copy
  }
}

enum ISODate {
  static let fractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()
  static let plain: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
  }()

  static func parse(_ value: Any?) -> Date? {
    guard let text = value as? String else { return nil }
    return fractional.date(from: text) ?? plain.date(from: text)
  }
}

public enum RunFileReader {
  public static func read(_ directory: URL) -> RunFiles {
    let journal = (try? String(contentsOf: directory.appendingPathComponent("journal.ndjson"), encoding: .utf8)) ?? ""
    let events = parseJournal(journal)
    return RunFiles(
      directory: directory,
      events: events,
      snapshot: parseSnapshot(object(directory, "snapshot.json")),
      heartbeat: parseHeartbeat(object(directory, "worker-heartbeat.json")),
      agentNote: parseAgentNote(object(directory, "agent-status.json")),
      workerExitReason: workerExitReason(directory),
      preflightProblem: parsePreflight(object(directory, "preflight.json")),
      resourceSamples: parseResources(
        (try? String(contentsOf: directory.appendingPathComponent("resources.ndjson"), encoding: .utf8)) ?? ""),
      qualification: qualificationFile(events, directory).flatMap(QualificationState.read)
    )
  }

  /// The state file the latest `qualification_started` names; a relative path is the run's.
  public static func qualificationFile(_ events: [JournalEvent], _ directory: URL) -> URL? {
    guard let path = events.last(where: { $0.type == "qualification_started" })?.stateFile else { return nil }
    return path.hasPrefix("/") ? URL(fileURLWithPath: path) : directory.appendingPathComponent(path)
  }

  /// `resources.ndjson` lines, as `resource_sample` events. Not part of the
  /// hash chain: a separate file so the journal stays small.
  public static func parseResources(_ text: String) -> [JournalEvent] {
    var samples: [JournalEvent] = []
    for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
      guard
        let data = line.data(using: .utf8),
        let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let at = ISODate.parse(raw["sampledAt"])
      else { continue }
      samples.append(
        JournalEvent(
          sequence: samples.count + 1, type: "resource_sample", timestamp: at, stepId: raw["stepId"] as? String,
          cpuPercent: (raw["cpuPercent"] as? NSNumber)?.doubleValue,
          memoryPressure: raw["memoryPressure"] as? String, substepId: raw["substepId"] as? String))
    }
    return samples
  }

  public static func parseJournal(_ text: String) -> [JournalEvent] {
    var events: [JournalEvent] = []
    for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
      guard
        let data = line.data(using: .utf8),
        let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let type = raw["type"] as? String,
        let timestamp = ISODate.parse(raw["timestamp"])
      else { continue }
      let payload = raw["payload"] as? [String: Any] ?? [:]
      let error = payload["error"] as? [String: Any]
      events.append(
        JournalEvent(
          sequence: raw["sequence"] as? Int ?? events.count + 1,
          type: type,
          timestamp: timestamp,
          stepId: payload["stepId"] as? String,
          durationMs: (payload["durationMs"] as? NSNumber)?.doubleValue,
          errorCode: error?["code"] as? String,
          errorSubject: error?["subject"] as? String,
          waitCode: payload["code"] as? String,
          waitDetail: payload["detail"] as? String,
          reason: payload["reason"] as? String,
          action: payload["action"] as? String,
          afterStepId: payload["afterStepId"] as? String,
          cpuPercent: (payload["cpuPercent"] as? NSNumber)?.doubleValue,
          memoryPressure: payload["memoryPressure"] as? String,
          whereRuns: payload["where"] as? String,
          load: payload["load"] as? String,
          substepId: payload["substepId"] as? String,
          phase: (payload["phase"] as? NSNumber)?.intValue,
          code: payload["code"] as? String,
          attempt: (payload["attempt"] as? NSNumber)?.intValue,
          maxAttempts: (payload["maxAttempts"] as? NSNumber)?.intValue,
          summary: payload["summary"] as? String,
          early: payload["early"] as? Bool ?? false,
          adopted: payload["adopted"] as? Bool ?? false,
          stateFile: payload["stateFile"] as? String,
          run: payload["run"] as? String,
          target: payload["target"] as? String,
          part: payload["part"] as? String
        ))
      if type.hasPrefix("macos_scratch") {
        let number = { (key: String) in (payload[key] as? NSNumber)?.doubleValue }
        events[events.count - 1].freeBytes = number("freeBytes")
        events[events.count - 1].neededBytes = number("neededBytes")
        events[events.count - 1].promisedBytes = number("promisedBytes")
        events[events.count - 1].waitedMs = number("waitedMs")
        events[events.count - 1].waitingFor = payload["for"] as? [String]
      }
    }
    return events
  }

  static func object(_ directory: URL, _ name: String) -> [String: Any]? {
    guard let data = try? Data(contentsOf: directory.appendingPathComponent(name)) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  static func parseSnapshot(_ raw: [String: Any]?) -> RunSnapshot? {
    guard let raw, let runId = raw["runId"] as? String, let state = raw["state"] as? String else { return nil }
    let lastError = raw["lastError"] as? [String: Any]
    return RunSnapshot(
      runId: runId,
      version: raw["version"] as? String,
      targetKind: raw["targetKind"] as? String,
      state: state,
      currentStep: raw["currentStep"] as? String,
      completedSteps: raw["completedSteps"] as? [String] ?? [],
      updatedAt: ISODate.parse(raw["updatedAt"]),
      lastErrorCode: lastError?["code"] as? String,
      lastErrorSubject: lastError?["subject"] as? String,
      lastErrorFix: lastError?["fix"] as? String
    )
  }

  static func parseHeartbeat(_ raw: [String: Any]?) -> WorkerHeartbeat? {
    guard let raw, let observed = ISODate.parse(raw["observedAt"]) else { return nil }
    let identity = raw["identity"] as? [String: Any]
    return WorkerHeartbeat(observedAt: observed, pid: (identity?["pid"] as? NSNumber)?.int32Value)
  }

  static func parseAgentNote(_ raw: [String: Any]?) -> AgentNote? {
    guard let raw, let message = raw["message"] as? String, !message.isEmpty,
      let updated = ISODate.parse(raw["updatedAt"])
    else { return nil }
    return AgentNote(message: message, updatedAt: updated)
  }

  static func parsePreflight(_ raw: [String: Any]?) -> PreflightProblem? {
    guard let raw, (raw["ok"] as? Bool) == false else { return nil }
    let checks = raw["checks"] as? [[String: Any]] ?? []
    let blocking = checks.first { ($0["ok"] as? Bool) == false && ($0["severity"] as? String ?? "error") == "error" }
    guard let message = blocking?["message"] as? String, !message.isEmpty else { return nil }
    return PreflightProblem(message: message, fix: blocking?["fix"] as? String)
  }

  /// Why a worker stopped, in its own words, when it left any.
  static func workerExitReason(_ directory: URL) -> String? {
    if let reason = object(directory, "worker-exit.json")?["reason"] as? String, !reason.isEmpty {
      return reason
    }
    guard let handle = try? FileHandle(forReadingFrom: directory.appendingPathComponent("worker.log")) else {
      return nil
    }
    defer { try? handle.close() }
    // Only the tail matters, and the log may be large.
    let size = (try? handle.seekToEnd()) ?? 0
    try? handle.seek(toOffset: size > 8192 ? size - 8192 : 0)
    let tail = String(decoding: handle.readDataToEndOfFile(), as: UTF8.self)
    return tail.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.last { !$0.isEmpty }
  }
}
