import Foundation

/// What earlier runs say about each step: how long it takes, how hard it
/// works the Mac, what it is made of, and how often a run that got past the
/// overnight verdict went on to finish without stopping.
///
/// The runner's journals are the evidence: every `step_completed` carries the
/// step's duration. A step's own median takes over from the typical value in
/// `StepCatalog` once at least `minimumSamples` completed runs of it exist.
/// With fewer, one odd sample (a Windows check that adopted an already finished
/// CI run in six seconds) would make the estimate worthless.
public struct DurationModel: Equatable {
  public static let minimumSamples = 5
  public static let window = 10


  public private(set) var samples: [String: [Double]] = [:]
  /// Measured load of each step, one value per sample: 2 busy, 1 moderate, 0 free.
  public private(set) var loads: [String: [Double]] = [:]
  /// The load the runner itself declares for a step (`step_started.load`).
  public private(set) var declared: [String: MacLoad] = [:]
  /// How each step loaded the Mac over its course, from the latest run that
  /// finished it with substeps: stretches of one level, in order.
  public private(set) var profiles: [String: [MacSegment]] = [:]
  /// For each earlier run that reached the verdict: did it finish without stopping?
  public private(set) var outcomesAfterVerdict: [Bool] = []

  public init() {}

  /// The cloud lane beside the local steps; it does not occupy the Mac.
  static let parallelSubsteps = Set(StepCatalog.cloudLanes.keys)

  /// Adds one run, in journal order.
  ///
  /// A step that reused an earlier artifact, or picked up a remote build that
  /// was already running, finished in seconds without doing the work; its
  /// duration says nothing about the next full run and is left out.
  public mutating func learn(from events: [JournalEvent]) {
    var shortcut = Set<String>()
    var shapes: [String: ShapeRecorder] = [:]
    for event in events {
      guard let id = event.stepId else { continue }
      switch event.type {
      case "step_started":
        let load = event.load.flatMap(MacLoad.init(rawValue:))
        if let load { declared[id] = load }
        // A step that moved to the cloud: the Mac's old samples of it no longer apply.
        if event.whereRuns == "cloud" { loads[id] = nil; profiles[id] = nil }
        shapes[id] = ShapeRecorder(start: event.timestamp, between: load ?? StepCatalog.info(id).mac)
      case "substep_started", "substep_completed":
        guard let sub = event.substepId, !Self.parallelSubsteps.contains(sub) else { continue }
        shapes[id]?.record(event, substepId: sub)
      case "resource_sample":
        // "warn" lasts for hours on this Mac with no release running; only
        // "critical" says the release is what squeezes it.
        let pressed = event.memoryPressure == "critical"
        guard let cpu = event.cpuPercent else { continue }
        loads[id, default: []].append(pressed || cpu >= 60 ? 2 : cpu >= 25 ? 1 : 0)
        if loads[id]!.count > 200 { loads[id]!.removeFirst() }
      case "step_failed":
        shortcut.remove(id)
      case "artifact_reused":
        shortcut.insert(id)
      case "remote_progress" where event.adopted || event.early:
        shortcut.insert(id)
      case "step_completed":
        // An early remote build is dispatched long before its step starts,
        // so the mark lives until the step ends, not until it starts.
        defer { shortcut.remove(id) }
        guard !shortcut.contains(id), let ms = event.durationMs, ms > 0 else { continue }
        samples[id, default: []].append(ms / 1000)
        if samples[id]!.count > Self.window { samples[id]!.removeFirst() }
        if var shape = shapes[id], shape.sawSubsteps {
          profiles[id] = shape.finish(at: event.timestamp)
        }
      default:
        break
      }
    }
    learnOutcome(events)
  }

  /// Runs still open, or abandoned without a failure, say nothing either way.
  private mutating func learnOutcome(_ events: [JournalEvent]) {
    // The runner says where the verdict fell; older runs gave it after the Windows check.
    guard
      let boundary = events.firstIndex(where: { $0.type == "unattended_ready" })
        ?? events.firstIndex(where: { $0.type == "step_completed" && $0.stepId == StepCatalog.verdictAfter })
    else { return }
    let after = events[(boundary + 1)...]
    if after.contains(where: { $0.type == "step_failed" || $0.type == "remote_failed" }) {
      outcomesAfterVerdict.append(false)
    } else if after.contains(where: { $0.type == "run_completed" }) {
      outcomesAfterVerdict.append(true)
    }
  }

  /// The runner's own word on a step's load, from the run being shown.
  public mutating func declare(from events: [JournalEvent]) {
    for event in events where event.type == "step_started" {
      if let id = event.stepId, let load = event.load.flatMap(MacLoad.init(rawValue:)) { declared[id] = load }
    }
  }

  /// How hard the step works the Mac: measured once there are enough
  /// samples of it, else what the runner declares, else the judgement in
  /// `StepCatalog`.
  public func load(_ stepId: String) -> MacLoad {
    guard let values = loads[stepId], values.count >= 3 else {
      return declared[stepId] ?? StepCatalog.info(stepId).mac
    }
    let mean = values.reduce(0, +) / Double(values.count)
    return mean >= 1.4 ? .high : mean >= 0.6 ? .medium : .low
  }

  public func expectedSeconds(_ stepId: String) -> Double {
    let typical = StepCatalog.info(stepId).typicalSeconds
    guard let values = samples[stepId], values.count >= Self.minimumSamples else { return typical }
    let sorted = values.sorted()
    let mid = sorted.count / 2
    return sorted.count % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  }

  /// Of ten runs that got past the verdict, how many finished without
  /// stopping. Until five such runs exist: 8, the count over releases
  /// 1.6.0–1.8.1 at the same boundary.
  public var finishOddsOutOfTen: Int {
    guard outcomesAfterVerdict.count >= 5 else { return 8 }
    let recent = outcomesAfterVerdict.suffix(Self.window)
    return Int((10 * Double(recent.filter { $0 }.count) / Double(recent.count)).rounded())
  }
}

/// Turns a step's substep events into how busy the Mac was, moment by
/// moment. Substeps may overlap (the x64 build starts while arm64 waits on
/// Apple): the Mac is busy while any substep on it is open, as busy as the
/// busiest; free while only cloud work is open; between substeps it carries
/// the step's own load.
struct ShapeRecorder {
  private var last: Date
  private let between: MacLoad
  private var open: [String: (cloud: Bool, load: MacLoad)] = [:]
  private var segments: [MacSegment] = []
  private(set) var sawSubsteps = false

  init(start: Date, between: MacLoad) {
    last = start
    self.between = between
  }

  private var level: MacLoad {
    let onMac = open.values.filter { !$0.cloud }.map(\.load)
    if onMac.contains(.high) { return .high }
    if onMac.contains(.medium) { return .medium }
    if !onMac.isEmpty { return .low }
    return open.isEmpty ? between : .low
  }

  private mutating func close(at moment: Date) {
    let seconds = moment.timeIntervalSince(last)
    guard seconds > 0 else { return }
    if segments.last?.load == level { segments[segments.count - 1].seconds += seconds } else {
      segments.append(MacSegment(load: level, seconds: seconds))
    }
    last = moment
  }

  mutating func record(_ event: JournalEvent, substepId: String) {
    sawSubsteps = true
    close(at: event.timestamp)
    if event.type == "substep_started" {
      open[substepId] = (event.whereRuns == "cloud", event.load.flatMap(MacLoad.init(rawValue:)) ?? .medium)
    } else {
      open[substepId] = nil
    }
  }

  mutating func finish(at moment: Date) -> [MacSegment] {
    close(at: moment)
    return segments
  }
}
