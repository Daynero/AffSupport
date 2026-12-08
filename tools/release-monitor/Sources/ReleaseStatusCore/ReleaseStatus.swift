import Foundation

/// Where a release stands, in the four things the owner asked to see:
/// is it moving, which stage, roughly how long is left, does it need them.
public struct ReleaseStatus: Equatable {
  public enum Phase: String, Equatable {
    /// A step is running and the worker is alive.
    case running
    /// The runner waits for the machine to calm down before a heavy step.
    case waiting
    /// A step failed and an agent says it is fixing it: nothing for the owner yet.
    case repairing
    /// A step failed, or the worker died, and nobody is on it.
    case attention
    /// The worker has gone quiet without saying why.
    case stalled
    case completed
    case cancelled
  }

  public enum StepState: String, Equatable { case done, running, failed, pending }

  /// Whether the owner can leave the release to run on its own (overnight).
  /// The runner gives the verdict after its first phase; until then the
  /// monitor says when it will come.
  public enum Verdict: Equatable {
    /// Not given yet; expected about `in` seconds from now, if known.
    case pending(inSeconds: Double?)
    /// "Можна йти": nothing ahead needs a person.
    case go(at: Date, oddsOutOfTen: Int)
    /// "Не йди": what to do before leaving, and why.
    case stay(action: String, reason: String?, at: Date)
  }

  public struct Step: Equatable {
    public let id: String
    public let title: String
    public let state: StepState
  }

  public var runId: String
  public var version: String?
  /// Where a finished run lands, as the owner names it ("next").
  public var targetLabel: String
  public var phase: Phase
  /// One stage, numbered among all of them: "Етап 10 з 15".
  public var stepNumber: Int
  public var stepCount: Int
  public var stepTitle: String
  /// A second line about the stage, when there is something worth saying.
  public var detail: String?
  /// Work running beside the stage, e.g. the Windows build started early.
  public var background: String?
  public var percent: Int
  /// Seconds left if nothing else goes wrong; nil once finished.
  public var remainingSeconds: Double?
  public var startedAt: Date?
  /// The newest sign of life: a journal event or the worker's heartbeat.
  public var lastSignalAt: Date?
  public var finishedAt: Date?
  /// One sentence, for `attention`, `stalled` and `repairing`.
  public var reason: String?
  /// What the owner should do about `reason`, when the runner says.
  public var action: String?
  /// Things worth knowing that do not stop the release (the channel serves
  /// an unexpected version, macOS auto-update is deferred): a yellow note.
  public var advisories: [Advisory] = []
  /// The runner's own words behind `reason`, for whoever opens "Деталі".
  public var reasonDetail: String?
  /// The current step has run much longer than it usually does.
  public var overrun: Bool
  public var steps: [Step]
  /// The Mac's load from now to the end, if nothing goes wrong: consecutive
  /// stretches of one level, in order. Empty once finished.
  public var macPlan: [MacSegment]
  /// Heavy local work now or within `MacBusy.horizon`: the one line about
  /// the Mac the owner wants. Nil when everything near is in the cloud.
  public var macBusy: MacBusy?
  /// The auto-update qualification beside the release, once the runner started it.
  public var qualification: Qualification?
  /// Nil for a runner that gives no verdict.
  public var verdict: Verdict?
  /// Whether any step failed in this run, retried or not.
  public var hadFailures: Bool
  /// The journal sequence of the failure `reason` is about.
  public var failureSequence: Int?
  /// The journal sequence of the worker that took over after a failure.
  public var resumedSequence: Int?
  public var directory: URL

  public var isFinished: Bool { phase == .completed || phase == .cancelled }

  /// The run asks the owner not to leave: the verdict box then carries the reason.
  public var verdictSaysStay: Bool {
    if case .stay? = verdict, !isFinished { return true }
    return false
  }

  public var title: String {
    "Реліз \(version ?? "") → \(targetLabel)"
      .replacingOccurrences(of: "Реліз  →", with: "Реліз →")
  }

  public var headline: String {
    switch phase {
    case .running: return "Реліз іде"
    case .waiting: return "Реліз іде · чекає, поки Mac звільниться"
    case .repairing: return "Збій — агент уже виправляє"
    case .attention: return "Потрібна твоя увага"
    case .stalled: return "Схоже, реліз завис"
    case .completed: return "Готово на \(targetLabel)"
    case .cancelled: return "Реліз скасовано"
    }
  }

  public var stageLine: String { "Етап \(stepNumber) з \(stepCount) · \(stepTitle)" }
}

public struct Advisory: Equatable {
  public var code: String
  public var reason: String
  public var action: String?
  public init(code: String, reason: String, action: String?) {
    self.code = code
    self.reason = reason
    self.action = action
  }
}

public struct MacBusy: Equatable {
  public static let horizon: TimeInterval = 10 * 60
  /// Seconds until the Mac gets busy; 0 when it already is.
  public var startsIn: Double
  public var seconds: Double
  /// The step that keeps it busy first.
  public var stepId: String
}

public struct MacSegment: Equatable {
  public var load: MacLoad
  public var seconds: Double
  public init(load: MacLoad, seconds: Double) {
    self.load = load
    self.seconds = seconds
  }
}

public enum StatusDeriver {
  /// `attention_needed` codes that warn without stopping the run.
  public static let advisoryCodes: Set<String> = [
    "channel-production", "native-updates", "promote-qualification", "QUALIFICATION_FAILED"
  ]

  /// The worker rewrites its heartbeat every 10 s; a minute of silence with
  /// its process gone means it died (the rule `worker-health.mjs` uses too).
  public static let deadAfter: TimeInterval = 60
  /// Silence this long, process or not, is reported as a stall.
  public static let stalledAfter: TimeInterval = 10 * 60
  /// Without a heartbeat file only the journal speaks, and a remote build
  /// keeps it quiet for most of an hour.
  public static let stalledWithoutHeartbeat: TimeInterval = 20 * 60
  public static let stalledWithoutHeartbeatRemote: TimeInterval = 60 * 60
  /// An agent's word about a stopped run expires, as in `release-panel-watch.mjs`.
  public static let agentNoteFresh: TimeInterval = 30 * 60

  /// - Parameter processAlive: whether a pid still runs; nil when unknown.
  public static func derive(
    _ files: RunFiles, model history: DurationModel, now: Date,
    processAlive: (Int32) -> Bool? = { _ in nil }
  ) -> ReleaseStatus {
    let events = files.events
    var model = history
    model.declare(from: events)
    // The steps in the order this run started them, then the rest in the
    // runner's order: older runs built the Mac before checking Windows.
    var plan: [String] = []
    for event in events where ["step_started", "step_completed", "step_not_declared"].contains(event.type) {
      if let id = event.stepId, !plan.contains(id) { plan.append(id) }
    }
    for id in StepCatalog.order where !plan.contains(id) { plan.append(id) }
    for id in events.compactMap(\.stepId) where !plan.contains(id) { plan.append(id) }
    // Runners that report the load of their steps also give the verdict.
    let givesVerdict = events.contains { $0.type == "step_started" && $0.load != nil }

    var done = Set<String>(files.snapshot?.completedSteps ?? [])
    var running: [String: Date] = [:]
    var remote = Set<String>()
    var lastFailure: JournalEvent?
    var lastFailureIndex = -1
    var lastStartIndex = -1
    var lastWorkerIndex = -1
    var lastWait: (index: Int, event: JournalEvent)?
    var completedAt: Date?
    var lastDoneIndex = -1
    var lastRetryIndex = -1
    var retry: [String: (attempt: Int, max: Int)] = [:]
    var earlyRemoteAt: [String: Date] = [:]
    var remoteDone = Set<String>()
    var laneDoneAt: [String: Date] = [:]
    var slowTargets: [String: JournalEvent] = [:]
    // A target waiting for another's room on the internal disk (at most 6 min).
    var roomWaits: [String: JournalEvent] = [:]
    var openSubsteps: [String: [String: Int]] = [:]
    var substepCount = 0
    var remoteFailure: (index: Int, event: JournalEvent)?
    // A step run wholly on GitHub does not load this Mac.
    let cloudSteps = Set(events.compactMap { event -> String? in
      event.type == "step_started" && event.whereRuns == "cloud" ? event.stepId : nil
    })
    // A step whose build starts on GitHub with the run; the verdict waits for the Mac's.
    let lanedSteps = Set(events.compactMap { event -> String? in
      event.type == "substep_started" ? event.substepId.flatMap { StepCatalog.cloudLanes[$0] } : nil
    })
    // The load this run's runner declares for each step it started.
    var declaredNow: [String: MacLoad] = [:]
    for event in events where event.type == "step_started" {
      if let id = event.stepId, let load = event.load.flatMap(MacLoad.init(rawValue:)) { declaredNow[id] = load }
    }
    // A Mac built wholly on GitHub gives the verdict when its step ends. A Mac
    // whose GitHub build feeds a local signing gives it once both the Windows
    // check and that build are done: the signing comes after the verdict.
    var verdictAfter: String? =
      givesVerdict ? (cloudSteps.contains("macos_package") ? "macos_package" : StepCatalog.verdictAfter) : nil
    let verdictWaitsForMacLane = givesVerdict && lanedSteps.contains("macos_package") && !cloudSteps.contains("macos_package")
    var verdictEvent: (index: Int, event: JournalEvent)?
    var lastAttention: (index: Int, event: JournalEvent)?
    var lastResumeIndex = -1
    var hadFailures = false
    var advisories: [Advisory] = []

    for (index, event) in events.enumerated() {
      switch event.type {
      case "worker_started":
        // A new worker starts from what is on disk: whatever the last one
        // was doing when it vanished is not running any more.
        running.removeAll()
        lastWorkerIndex = index
        lastResumeIndex = index
      case "step_started":
        if let id = event.stepId { running[id] = event.timestamp }
        lastStartIndex = index
      case "step_completed", "step_not_declared":
        if let id = event.stepId { done.insert(id); running[id] = nil; retry[id] = nil }
        lastDoneIndex = index
      case "step_retry":
        // A transient failure the runner retries by itself: not the owner's.
        if let id = event.stepId { retry[id] = (event.attempt ?? 2, event.maxAttempts ?? event.attempt ?? 2) }
        lastRetryIndex = index
        lastResumeIndex = index
      case "remote_retry":
        lastResumeIndex = index
      case "verdict_pending":
        verdictAfter = event.afterStepId
      case "unattended_ready":
        verdictEvent = (index, event)
        if let after = event.afterStepId { verdictAfter = after }
      case "substep_started":
        // A cloud lane dispatched with the run: its step waits on it later.
        if let sub = event.substepId, let id = StepCatalog.cloudLanes[sub] {
          if running[id] == nil, !done.contains(id) {
            remote.insert(id)
            if earlyRemoteAt[id] == nil { earlyRemoteAt[id] = event.timestamp }
          }
        } else if let sub = event.substepId, let id = event.stepId {
          substepCount += 1
          openSubsteps[id, default: [:]][sub] = substepCount
        }
      case "substep_completed":
        if let sub = event.substepId, let id = StepCatalog.cloudLanes[sub] {
          remoteDone.insert(id)
          if laneDoneAt[id] == nil { laneDoneAt[id] = event.timestamp }
        } else if let sub = event.substepId, let id = event.stepId {
          openSubsteps[id]?[sub] = nil
        }
      case "attention_needed" where advisoryCodes.contains(event.code ?? ""):
        advisories.removeAll { $0.code == event.code }
        advisories.append(
          Advisory(code: event.code ?? "", reason: event.reason ?? "Є зауваження до релізу.", action: event.action))
      case "attention_needed":
        lastAttention = (index, event)
        if event.phase != 2 { verdictEvent = (index, event) }
      case "step_failed":
        hadFailures = true
        if let id = event.stepId { running[id] = nil }
        lastFailure = event
        lastFailureIndex = index
      case "resource_wait" where event.reason != "RESOURCE_WAIT_OVERRIDDEN":
        lastWait = (index, event)
      case "remote_progress":
        if let id = event.stepId {
          remote.insert(id)
          if event.early, earlyRemoteAt[id] == nil { earlyRemoteAt[id] = event.timestamp }
          // A new dispatch replaces a failed one.
          if remoteFailure?.event.stepId == id {
            remoteFailure = nil
            lastResumeIndex = index
          }
        }
      case "remote_completed":
        if let id = event.stepId { remoteDone.insert(id) }
      case "remote_failed":
        remoteFailure = (index, event)
      case "macos_scratch":
        // The Mac app is processed in the release folder on LaCie, not on the internal disk: slower.
        // `part: image` is the disk image's place; without it, the app's.
        if let target = event.target {
          let key = target + "/" + (event.part ?? "app")
          slowTargets[key] = event.whereRuns == "release" ? event : nil
          if event.part == nil { roomWaits[target] = nil }
        }
      case "macos_scratch_waiting":
        if let target = event.target { roomWaits[target] = event }
      case "qualification_skipped":
        advisories.removeAll { $0.code == "QUALIFICATION_SKIPPED" }
        advisories.append(Advisory(
          code: "QUALIFICATION_SKIPPED",
          reason: "Перевірки автооновлення не буде: \(Wording.skipReason(event.reason)).",
          action: "Без неї реліз не можна випустити на всіх."))
      case "run_completed":
        completedAt = event.timestamp
      default:
        break
      }
    }

    let state = files.snapshot?.state
    let failureOpen =
      lastFailure != nil && lastFailureIndex > max(lastStartIndex, lastWorkerIndex, lastRetryIndex)
    // A red remote build needs the owner at once, even while local steps run.
    let openRemoteFailure =
      remoteFailure.flatMap { failure in
        failure.index > lastRetryIndex && !(failure.event.stepId.map(done.contains) ?? false) ? failure.event : nil
      }
    let failedId = failureOpen ? lastFailure?.stepId : nil

    // The stage shown: what runs; else what failed; else what comes next.
    let runningInOrder = plan.filter { running[$0] != nil }
    let currentId =
      runningInOrder.first ?? failedId ?? plan.first { !done.contains($0) } ?? plan.last ?? "preflight"
    let stepNumber = (plan.firstIndex(of: currentId) ?? 0) + 1

    // Estimate: walk the plan in order, adding what each unfinished step has
    // left. A remote build dispatched early runs beside the local steps, so
    // its step costs only what the build still needs once they are done.
    var remaining = 0.0
    var progressed = 0.0
    var total = 0.0
    var overrun = false
    var untilVerdict: Double?
    var macPlan: [MacSegment] = []
    var owned: [(id: String, offset: Double, load: MacLoad, seconds: Double)] = []
    var owner = ""
    func occupy(_ load: MacLoad, _ seconds: Double) {
      guard seconds > 0 else { return }
      owned.append((owner, (owned.last.map { $0.offset + $0.seconds } ?? 0), load, seconds))
      if macPlan.last?.load == load { macPlan[macPlan.count - 1].seconds += seconds } else {
        macPlan.append(MacSegment(load: load, seconds: seconds))
      }
    }
    for id in plan {
      let before = remaining
      // Of a laned step's time, the wait for its cloud build leaves the Mac free.
      var laneWait = 0.0
      owner = id
      defer {
        if id == verdictAfter { untilVerdict = remaining }
        occupy(.low, min(laneWait, remaining - before))
        let share = max(0, remaining - before - laneWait)
        // A step whose shape is known (from its substeps last time) lends
        // its time to that shape, so a Mac build shows its waits on Apple as
        // the cloud's. A running step continues from as far as it has got.
        // Until a laned run has been learned, the profile is the old full local build's.
        let stale = lanedSteps.contains(id) && !model.laned.contains(id)
        let shape = cloudSteps.contains(id) || stale ? [] : model.profiles[id] ?? []
        let load = stale ? declaredNow[id] ?? .medium : model.load(id)
        let length = shape.reduce(0) { $0 + $1.seconds }
        if share > 0, length > 0 {
          let expected = model.expectedSeconds(id)
          let gone = running[id].map { min(1, max(0, now.timeIntervalSince($0) / expected)) } ?? 0
          var skip = gone * length
          var rest: [MacSegment] = []
          for segment in shape {
            let left = segment.seconds - skip
            skip = max(0, skip - segment.seconds)
            if left > 0 { rest.append(MacSegment(load: segment.load, seconds: left)) }
          }
          let restLength = rest.reduce(0) { $0 + $1.seconds }
          if restLength > 0 {
            for segment in rest { occupy(segment.load, share * segment.seconds / restLength) }
          } else {
            occupy(shape.last?.load ?? load, share)
          }
        } else {
          occupy(cloudSteps.contains(id) ? .low : load, share)
        }
      }
      let laneSeconds = model.expectedSeconds(id)
      // A laned step works on this Mac after its cloud build: signing, Apple, the DMG.
      // The internal disk makes it much shorter than LaCie; each is learned on its own.
      let tail =
        earlyRemoteAt[id] != nil && !cloudSteps.contains(id)
        ? model.expectedTail(id, on: ScratchPlace.of(events, step: id)) : 0
      let expected = laneSeconds + tail
      total += expected
      let laneLeft: Double? = earlyRemoteAt[id].map { started in
        remoteDone.contains(id) ? 0 : max(0, laneSeconds - now.timeIntervalSince(started))
      }
      if done.contains(id) {
        progressed += expected
      } else if let started = running[id] {
        let elapsed = max(0, now.timeIntervalSince(started))
        if let laneLeft {
          // The tail starts when both the step and its cloud build are there.
          let tailFrom = laneDoneAt[id].map { max($0, started) }
          let tailGone = tailFrom.map { max(0, now.timeIntervalSince($0)) } ?? 0
          let tailLeft = max(0, tail - tailGone)
          let left = laneLeft + tailLeft
          progressed += max(0, expected - left) * 0.95
          remaining += max(left, 60)
          laneWait = laneLeft
          if tail > 0, tailGone > max(tail * 1.25, tail + 10 * 60) { overrun = true }
        } else {
          progressed += min(elapsed, expected * 0.95)
          remaining += max(expected - elapsed, 60)
          let slow = max(expected, StepCatalog.info(id).slowSeconds)
          if elapsed > max(slow * 1.25, slow + 10 * 60) { overrun = true }
        }
      } else if let laneLeft {
        // The cloud build runs beside the steps before it; only what outlasts them waits.
        progressed += max(0, laneSeconds - laneLeft) * 0.95
        laneWait = max(laneLeft - remaining, 0)
        remaining += max(laneWait + tail, 30)
      } else {
        remaining += expected
      }
    }

    if verdictWaitsForMacLane, verdictAfter == StepCatalog.verdictAfter, let started = earlyRemoteAt["macos_package"] {
      let laneLeft =
        remoteDone.contains("macos_package")
        ? 0 : max(60, model.expectedSeconds("macos_package") - now.timeIntervalSince(started))
      untilVerdict = max(untilVerdict ?? 0, laneLeft)
    }

    let heartbeat = files.heartbeat
    let lastEventAt = events.last?.timestamp
    let lastSignal = [heartbeat?.observedAt, lastEventAt].compactMap { $0 }.max()
    let silence = lastSignal.map { now.timeIntervalSince($0) } ?? 0

    var status = ReleaseStatus(
      runId: files.runId,
      version: files.snapshot?.version,
      targetLabel: targetLabel(files.snapshot?.targetKind),
      phase: .running,
      stepNumber: stepNumber,
      stepCount: plan.count,
      stepTitle: StepCatalog.info(currentId).title,
      detail: nil,
      background: nil,
      percent: total > 0 ? min(99, Int(100 * progressed / total)) : 0,
      remainingSeconds: remaining,
      startedAt: events.first?.timestamp,
      lastSignalAt: lastSignal,
      finishedAt: nil,
      reason: nil,
      action: nil,
      reasonDetail: nil,
      overrun: overrun,
      steps: plan.map { id in
        let state: ReleaseStatus.StepState =
          done.contains(id) ? .done : running[id] != nil ? .running : id == failedId ? .failed : .pending
        return ReleaseStatus.Step(id: id, title: StepCatalog.info(id).title, state: state)
      },
      macPlan: macPlan,
      macBusy: busySoon(owned),
      verdict: nil,
      hadFailures: hadFailures,
      failureSequence: nil,
      resumedSequence: nil,
      directory: files.directory
    )
    // "Не йди" lasts until the run moves again; "можна йти" is final.
    if let (index, event) = verdictEvent, event.type == "unattended_ready" || index > lastResumeIndex {
      status.verdict =
        event.type == "unattended_ready"
        ? .go(at: event.timestamp, oddsOutOfTen: model.finishOddsOutOfTen)
        : .stay(
          action: event.action ?? event.reason ?? "Реліз чекає на тебе.",
          reason: event.action == nil ? nil : event.reason, at: event.timestamp)
    } else if verdictAfter != nil {
      status.verdict = .pending(inSeconds: untilVerdict)
    }
    status.advisories = advisories
    if !slowTargets.isEmpty, !done.contains("macos_package") {
      // The app's own event says why; the image's follows from it.
      let why = slowTargets.sorted { $0.key < $1.key }.lazy.compactMap { Wording.scratchSlowWhy($0.value) }.first
      status.advisories.append(Advisory(
        code: "MACOS_SCRATCH_SLOW",
        reason: "Крок Mac іде повільним шляхом: у теці релізу на LaCie, а не на внутрішньому диску.",
        action: why.map { "Причина: \($0)" }))
    }
    if let state = files.qualification {
      let started = events.last { $0.type == "qualification_started" }
      status.qualification = Qualification.from(state, run: started?.run, now: now)
    }
    if lastFailure != nil, max(lastWorkerIndex, lastRetryIndex) > lastFailureIndex {
      status.resumedSequence = events[max(lastWorkerIndex, lastRetryIndex)].sequence
    }
    let aside = plan.filter { earlyRemoteAt[$0] != nil && !done.contains($0) && running[$0] == nil }
    if !aside.isEmpty {
      let building = aside.filter { !remoteDone.contains($0) }.map(StepCatalog.platform)
      let built = aside.filter { remoteDone.contains($0) }.map(StepCatalog.platform)
      status.background =
        building.isEmpty
        ? "\(built.joined(separator: " і ")) на GitHub уже зібрано"
        : "Паралельно \(building.joined(separator: " і ")) \(building.count > 1 ? "збираються" : "збирається") на GitHub"
    }

    if state == "completed" || completedAt != nil {
      status.phase = .completed
      status.percent = 100
      status.remainingSeconds = nil
      status.macPlan = []
      status.macBusy = nil
      status.finishedAt = completedAt ?? files.snapshot?.updatedAt
      status.stepNumber = plan.count
      status.stepTitle = StepCatalog.info(plan.last ?? currentId).title
      return status
    }
    if state == "cancelled" || state == "cancelling" {
      status.phase = .cancelled
      status.remainingSeconds = nil
      status.finishedAt = files.snapshot?.updatedAt
      return status
    }

    if let failure = (failureOpen || state == "blocked" ? lastFailure : nil) ?? openRemoteFailure {
      status.failureSequence = failure.sequence
      if let note = files.agentNote, now.timeIntervalSince(note.updatedAt) < agentNoteFresh {
        status.phase = .repairing
        status.reason = note.message
      } else {
        status.phase = .attention
        let preflight = failure.stepId == "preflight" ? files.preflightProblem : nil
        status.reason =
          failure.type == "remote_failed"
          ? "Збірка \(StepCatalog.platform(failure.stepId ?? "")) на GitHub не пройшла."
          : preflight?.message
            ?? Wording.failure(stepId: failure.stepId, code: failure.errorCode, subject: failure.errorSubject)
        status.reasonDetail = preflight?.fix ?? Wording.excerpt(failure.errorSubject)
        // The runner's own sentence for the owner, when it wrote one.
        if let (index, said) = lastAttention, index > lastResumeIndex {
          status.reason = said.reason ?? status.reason
          status.action = said.action
        }
      }
      return status
    }
    if state == "blocked", let snapshot = files.snapshot {
      // Refused before any step ran: the preflight or the worker said no.
      status.failureSequence = -Int(snapshot.updatedAt?.timeIntervalSince1970 ?? 0)
      if let note = files.agentNote, now.timeIntervalSince(note.updatedAt) < agentNoteFresh {
        status.phase = .repairing
        status.reason = note.message
        return status
      }
      status.phase = .attention
      switch snapshot.lastErrorCode {
      case "PREFLIGHT_REFUSED":
        status.reason = files.preflightProblem?.message ?? "Перевірка перед стартом не пустила реліз."
        status.reasonDetail = files.preflightProblem?.fix ?? snapshot.lastErrorFix ?? snapshot.lastErrorSubject
      case "WORKER_REFUSED":
        status.reason = "Процес релізу відмовився стартувати."
        status.reasonDetail = files.workerExitReason ?? snapshot.lastErrorSubject
      default:
        status.reason = "Реліз зупинився."
        status.reasonDetail = snapshot.lastErrorSubject ?? files.workerExitReason
      }
      return status
    }

    // Liveness. A dead worker is a fact only with a heartbeat to date it and
    // a pid to ask about; otherwise silence is reported, at a longer fuse.
    if let heartbeat, let pid = heartbeat.pid, silence > deadAfter, processAlive(pid) == false {
      status.phase = .attention
      status.reason = "Процес релізу зупинився й нічого не пояснив."
      status.reasonDetail = files.workerExitReason
      status.failureSequence = -Int(heartbeat.observedAt.timeIntervalSince1970)
      return status
    }
    let quietRemote = runningInOrder.contains { StepCatalog.remoteSteps.contains($0) }
    let fuse =
      heartbeat != nil
      ? stalledAfter : quietRemote ? stalledWithoutHeartbeatRemote : stalledWithoutHeartbeat
    if silence > fuse {
      status.phase = .stalled
      status.reason = "Від процесу релізу немає звістки \(Wording.duration(silence))."
      status.reasonDetail = files.workerExitReason
      return status
    }

    if runningInOrder.isEmpty, let wait = lastWait, wait.index > max(lastStartIndex, lastDoneIndex) {
      status.phase = .waiting
      status.detail = Wording.wait(code: wait.event.waitCode)
      return status
    }

    let innermost = Substeps.innermost(openSubsteps[currentId] ?? [:], order: { $0 }).last?.id
    status.detail = Wording.stepDetail(
      currentId, remote: remote.contains(currentId) && !remoteDone.contains(currentId),
      substep: innermost, laned: lanedSteps.contains(currentId))
    // While the other architecture is with Apple, a waiting one is what this Mac is about.
    if currentId == "macos_package", innermost.map({ $0.hasPrefix("notarize") }) ?? true,
      let wait = roomWaits.sorted(by: { $0.key < $1.key }).first?.value
    {
      status.detail = Wording.scratchWait(wait)
    }
    if let attempt = retry[currentId] {
      status.detail = "Відновлюю після збою (спроба \(attempt.attempt) з \(attempt.max))"
    }
    if overrun, let started = running[currentId] {
      let usual = Wording.duration(model.expectedSeconds(currentId))
      status.detail = "Триває \(Wording.duration(now.timeIntervalSince(started))) — довше звичного (≈ \(usual))"
    }
    return status
  }

  /// The first busy stretch, if it starts within the horizon; a free gap
  /// under two minutes does not end it.
  static func busySoon(_ owned: [(id: String, offset: Double, load: MacLoad, seconds: Double)]) -> MacBusy? {
    guard let first = owned.firstIndex(where: { $0.load != .low }), owned[first].offset <= MacBusy.horizon else {
      return nil
    }
    var end = first
    while end + 1 < owned.count, owned[end + 1].load != .low || owned[end + 1].seconds < 120 { end += 1 }
    while end > first, owned[end].load == .low { end -= 1 }
    let seconds = owned[first...end].reduce(0) { $0 + $1.seconds }
    // A minute of load is not worth a line.
    guard seconds >= 120 else { return nil }
    return MacBusy(startsIn: owned[first].offset, seconds: seconds, stepId: owned[first].id)
  }

  static func targetLabel(_ kind: String?) -> String {
    // The production target lands on the next channel; promotion to every
    // user is a separate decision the runner does not make.
    kind == "sandbox" ? "пісочницю" : "next"
  }
}
