import Foundation
import XCTest

@testable import ReleaseStatusCore

private let t0 = Date(timeIntervalSince1970: 1_796_648_000)
private let dir = URL(fileURLWithPath: "/tmp/run/38d53970-20ff-4ff5-bc26-f7c5fc4cff19")

/// A journal written by hand: `(minutes after t0, type, stepId, extra)`.
private func journal(_ lines: [(Double, String, String?, [String: Any])]) -> [JournalEvent] {
  let text = lines.enumerated().map { index, line -> String in
    var payload = line.3
    if let step = line.2 { payload["stepId"] = step }
    let event: [String: Any] = [
      "schemaVersion": 1, "runId": "r", "sequence": index + 1, "type": line.1, "payload": payload,
      "timestamp": ISODate.fractional.string(from: t0.addingTimeInterval(line.0 * 60))
    ]
    return String(data: try! JSONSerialization.data(withJSONObject: event), encoding: .utf8)!
  }.joined(separator: "\n")
  return RunFileReader.parseJournal(text + "\n")
}

private func files(
  _ events: [JournalEvent], state: String = "running", heartbeatAt: Double? = nil, pid: Int32? = nil,
  agent: AgentNote? = nil
) -> RunFiles {
  RunFiles(
    directory: dir, events: events,
    snapshot: RunSnapshot(runId: dir.lastPathComponent, version: "1.8.1", targetKind: "production", state: state),
    heartbeat: heartbeatAt.map { WorkerHeartbeat(observedAt: t0.addingTimeInterval($0 * 60), pid: pid) },
    agentNote: agent)
}

private func at(_ minutes: Double) -> Date { t0.addingTimeInterval(minutes * 60) }

/// Every step before `stepId` started and completed, a minute apart.
private func through(_ stepId: String) -> [(Double, String, String?, [String: Any])] {
  var lines: [(Double, String, String?, [String: Any])] = [(0, "worker_started", nil, ["pid": 1])]
  for (index, id) in StepCatalog.order.prefix { $0 != stepId }.enumerated() {
    lines.append((Double(index), "step_started", id, [:]))
    lines.append((Double(index) + 0.5, "step_completed", id, ["durationMs": 30_000]))
  }
  return lines
}

final class StatusTests: XCTestCase {
  func testRunningStepSaysWhereAndHowLong() {
    let events = journal(through("macos_package") + [(10, "step_started", "macos_package", [:])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 20), model: DurationModel(), now: at(20))
    XCTAssertEqual(s.phase, .running)
    XCTAssertEqual(s.stageLine, "Етап 9 з 15 · Збірка для Mac")
    XCTAssertEqual(s.title, "Реліз 1.8.1 → next")
    // The rest of the Mac build (1341 s − 10 min) plus every later step.
    let later = StepCatalog.steps.drop { $0.id != "publish" }.reduce(0) { $0 + $1.typicalSeconds }
    XCTAssertEqual(s.remainingSeconds!, 1341 - 600 + later, accuracy: 1)
    XCTAssertGreaterThan(s.percent, 0)
    XCTAssertLessThan(s.percent, 99)
  }

  func testFailureNobodyIsOnNeedsTheOwnerInOneSentence() {
    let subject = "npm run beta:package -- --arch=x64 — {}\nThe target environment is running on port 43140. Finish its work"
    let events = journal(through("beta_package") + [
      (5, "step_started", "beta_package", [:]),
      (30, "step_failed", "beta_package", ["durationMs": 1_500_000, "error": ["code": "GATE_FAILED", "subject": subject]]),
      (30.1, "handoff_enqueued", nil, [:])
    ])
    let s = StatusDeriver.derive(files(events, state: "blocked", heartbeatAt: 30), model: DurationModel(), now: at(40))
    XCTAssertEqual(s.phase, .attention)
    XCTAssertEqual(s.headline, "Потрібна твоя увага")
    XCTAssertEqual(s.reason, "Порт бети зайнятий іншою програмою, тож збірку зупинено.")
    XCTAssertEqual(s.stageLine, "Етап 4 з 15 · Збірка бети")
    XCTAssertTrue(s.reasonDetail!.hasPrefix("{}"), "the command line is not shown to the owner")
    XCTAssertEqual(s.steps.first { $0.id == "beta_package" }?.state, .failed)
  }

  func testAnAgentsFreshWordTurnsAFailureIntoRepair() {
    let events = journal(through("readiness") + [
      (5, "step_started", "readiness", [:]),
      (6, "step_failed", "readiness", ["error": ["code": "GATE_FAILED", "subject": "Promotion check against beta"]])
    ])
    let note = AgentNote(message: "Агент виправляє гілку beta", updatedAt: at(10))
    let fresh = StatusDeriver.derive(files(events, agent: note), model: DurationModel(), now: at(20))
    XCTAssertEqual(fresh.phase, .repairing)
    XCTAssertEqual(fresh.reason, "Агент виправляє гілку beta")
    let stale = StatusDeriver.derive(files(events, agent: note), model: DurationModel(), now: at(60))
    XCTAssertEqual(stale.phase, .attention)
    XCTAssertEqual(stale.reason, "Код релізу не збігається з гілкою beta.")
  }

  func testANewWorkerAfterAFailureIsRunningAgain() {
    let events = journal(through("beta_verify") + [
      (5, "step_started", "beta_verify", [:]),
      (6, "step_failed", "beta_verify", ["error": ["code": "GATE_FAILED"]]),
      (7, "handoff_enqueued", nil, [:]),
      (50, "worker_started", nil, ["pid": 2]),
      (51, "step_started", "beta_verify", [:])
    ])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 52), model: DurationModel(), now: at(52))
    XCTAssertEqual(s.phase, .running)
    XCTAssertEqual(s.resumedSequence, events[events.count - 2].sequence)
    let notices = Notices.facts(s, events: events, now: at(52)).map(\.title)
    XCTAssertTrue(notices.contains("Реліз продовжився"))
  }

  func testAnAutomaticRetryIsNotTheOwnersProblem() {
    let events = journal(through("macos_package") + [
      (5, "step_started", "macos_package", [:]),
      (6, "step_failed", "macos_package", ["error": ["code": "GATE_FAILED", "subject": "git ls-remote failed"]]),
      (6.1, "step_retry", "macos_package", ["attempt": 2, "maxAttempts": 3, "reason": "transient"]),
      (6.5, "step_started", "macos_package", [:])
    ])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 7), model: DurationModel(), now: at(7))
    XCTAssertEqual(s.phase, .running)
    XCTAssertEqual(s.detail, "Відновлюю після збою (спроба 2 з 3)")
    // Retries spent: the last failure has no retry after it.
    let spent = journal(through("macos_package") + [
      (5, "step_started", "macos_package", [:]),
      (6, "step_retry", "macos_package", ["attempt": 2, "maxAttempts": 2]),
      (6.5, "step_started", "macos_package", [:]),
      (8, "step_failed", "macos_package", ["error": ["code": "GATE_FAILED", "subject": "git ls-remote failed"]])
    ])
    let failed = StatusDeriver.derive(files(spent, heartbeatAt: 8), model: DurationModel(), now: at(9))
    XCTAssertEqual(failed.phase, .attention)
    XCTAssertEqual(failed.reason, "Збій мережі.")
  }

  func testARedWindowsBuildNeedsTheOwnerWhileLocalStepsRun() {
    let events = journal(through("beta_package") + [
      (0.2, "remote_progress", "windows_smoke", ["runId": 1, "early": true, "adopted": false]),
      (5, "step_started", "beta_package", [:]),
      (8, "remote_failed", "windows_smoke", ["workflowRunId": 1, "error": ["code": "GATE_FAILED", "subject": "format"]])
    ])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 9), model: DurationModel(), now: at(9))
    XCTAssertEqual(s.phase, .attention)
    XCTAssertEqual(s.reason, "Збірка Windows на GitHub не пройшла.")
    XCTAssertEqual(s.stageLine, "Етап 4 з 15 · Збірка бети")
  }

  func testAnEarlyWindowsBuildShortensTheWaitForItsStep() {
    let base = through("beta_package") + [(5, "step_started", "beta_package", [:])]
    let late = StatusDeriver.derive(files(journal(base), heartbeatAt: 6), model: DurationModel(), now: at(6))
    let early = StatusDeriver.derive(
      files(journal(base + [(0.2, "remote_progress", "windows_smoke", ["early": true])]), heartbeatAt: 6),
      model: DurationModel(), now: at(6))
    XCTAssertEqual(early.background, "Паралельно Windows збирається на GitHub")
    XCTAssertLessThan(early.remainingSeconds!, late.remainingSeconds! - 600)
  }

  func testADeadWorkerIsAttentionAndASilentOneIsAStall() {
    let events = journal(through("beta_package") + [(5, "step_started", "beta_package", [:])])
    let dead = StatusDeriver.derive(
      files(events, heartbeatAt: 6, pid: 4242), model: DurationModel(), now: at(8), processAlive: { _ in false })
    XCTAssertEqual(dead.phase, .attention)
    XCTAssertEqual(dead.reason, "Процес релізу зупинився й нічого не пояснив.")
    let alive = StatusDeriver.derive(
      files(events, heartbeatAt: 6, pid: 4242), model: DurationModel(), now: at(8), processAlive: { _ in true })
    XCTAssertEqual(alive.phase, .running)
    let silent = StatusDeriver.derive(
      files(events, heartbeatAt: 6, pid: 4242), model: DurationModel(), now: at(17), processAlive: { _ in true })
    XCTAssertEqual(silent.phase, .stalled)
    XCTAssertEqual(silent.reason, "Від процесу релізу немає звістки 11 хв.")
  }

  func testAQuietRemoteBuildIsNotAStallWithoutAHeartbeat() {
    let events = journal(through("publish") + [
      (5, "step_started", "publish", [:]),
      (6, "remote_progress", "publish", ["runId": 1])
    ])
    let s = StatusDeriver.derive(files(events), model: DurationModel(), now: at(46))
    XCTAssertEqual(s.phase, .running)
    XCTAssertEqual(s.detail, "Windows збирається на GitHub")
    let local = journal(through("beta_package") + [(5, "step_started", "beta_package", [:])])
    XCTAssertEqual(StatusDeriver.derive(files(local), model: DurationModel(), now: at(46)).phase, .stalled)
  }

  func testWaitingForTheMachineIsItsOwnState() {
    let events = journal(through("prepare") + [
      (1, "resource_wait", "prepare", ["code": "RESOURCE_BUSY", "detail": "memory pressure is warn"])
    ])
    let s = StatusDeriver.derive(files(events, state: "waiting_resource", heartbeatAt: 2), model: DurationModel(), now: at(2))
    XCTAssertEqual(s.phase, .waiting)
    XCTAssertEqual(s.stageLine, "Етап 2 з 15 · Підготовка коду")
  }

  func testACompletedRunIsDoneOnNext() {
    var lines = through("live_verify")
    lines += [(20, "step_started", "live_verify", [:]), (21, "step_completed", "live_verify", ["durationMs": 1]),
              (21, "run_completed", nil, [:])]
    let s = StatusDeriver.derive(files(journal(lines), state: "completed"), model: DurationModel(), now: at(500))
    XCTAssertEqual(s.phase, .completed)
    XCTAssertEqual(s.percent, 100)
    XCTAssertEqual(s.headline, "Готово на next")
    XCTAssertNil(s.remainingSeconds)
  }

  func testAnUnknownStepIsShownNotDropped() {
    let events = journal([(0, "worker_started", nil, [:]), (1, "step_started", "sign_universe", [:])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 1), model: DurationModel(), now: at(2))
    XCTAssertEqual(s.stepCount, 16)
    XCTAssertEqual(s.stepTitle, "Додатковий етап")
  }
}

final class DurationModelTests: XCTestCase {
  func testOwnHistoryTakesOverOnlyWithEnoughRuns() {
    var model = DurationModel()
    for minutes in [20.0, 25, 90, 22] {
      model.learn(from: journal([(0, "step_completed", "macos_package", ["durationMs": minutes * 60_000])]))
    }
    XCTAssertEqual(model.expectedSeconds("macos_package"), 1341, "four runs are not enough")
    model.learn(from: journal([(0, "step_completed", "macos_package", ["durationMs": 24 * 60_000])]))
    XCTAssertEqual(model.expectedSeconds("macos_package"), 24 * 60)
  }

  func testShortcutsSayNothingAboutAFullRun() {
    var model = DurationModel()
    for _ in 0..<5 {
      model.learn(from: journal([
        (0, "remote_progress", "windows_smoke", ["adopted": true]),
        (0, "step_completed", "windows_smoke", ["durationMs": 6_000]),
        (1, "step_started", "beta_package", [:]),
        (1, "artifact_reused", "beta_package", [:]),
        (2, "step_completed", "beta_package", ["durationMs": 2_000])
      ]))
    }
    XCTAssertEqual(model.expectedSeconds("windows_smoke"), 3106)
    XCTAssertEqual(model.expectedSeconds("beta_package"), 485)
  }
}

final class NoticeTests: XCTestCase {
  func testEachFactIsShownOnceAndOldNewsSilently() {
    let events = journal(through("macos_package") + [(10, "step_started", "macos_package", [:])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 10), model: DurationModel(), now: at(10))
    var seen = Set<String>()
    let first = Notices.due(Notices.facts(s, events: events, now: at(10)), seen: &seen, now: at(10))
    XCTAssertEqual(first.map(\.title), ["Реліз 1.8.1 почався", "Бету зібрано й перевірено", "Windows перевірено"])
    XCTAssertEqual(Notices.due(Notices.facts(s, events: events, now: at(11)), seen: &seen, now: at(11)), [])
    // The monitor started an hour into the run: the start is old news.
    var late = Set<String>()
    XCTAssertEqual(Notices.due(Notices.facts(s, events: events, now: at(70)), seen: &late, now: at(70)), [])
    XCTAssertTrue(late.contains("\(s.runId):start"))
  }
}

final class StepCatalogTests: XCTestCase {
  /// The runner's step list and this one must not drift apart.
  func testStepsMatchTheRunner() throws {
    let source = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/lib/release/steps.mjs")
    let text = try String(contentsOf: source, encoding: .utf8)
    let start = try XCTUnwrap(text.range(of: "export const STEP_IDS"))
    let end = try XCTUnwrap(text.range(of: "]);", range: start.upperBound..<text.endIndex))
    let block = String(text[start.upperBound..<end.lowerBound])
      .split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined()
    let regex = try NSRegularExpression(pattern: "'([a-z_]+)'")
    let ids = regex.matches(in: block, range: NSRange(block.startIndex..., in: block)).map {
      String(block[Range($0.range(at: 1), in: block)!])
    }
    // The same steps; the order may differ while the relspeed runner (Windows
    // before Mac) and the older one are both in use — a run shows its own.
    XCTAssertEqual(ids.count, StepCatalog.order.count)
    XCTAssertEqual(Set(ids), Set(StepCatalog.order))
  }
}

final class RefusalTests: XCTestCase {
  func testARefusedPreflightSpeaksInItsOwnWords() {
    var f = RunFiles(
      directory: dir, events: [],
      snapshot: RunSnapshot(runId: "r", version: "1.8.2", state: "blocked", lastErrorCode: "PREFLIGHT_REFUSED",
        lastErrorSubject: "beta-ports"),
      preflightProblem: PreflightProblem(message: "Порт 43140 зайнятий іншою бетою.", fix: "Зупини бету perf-bench."))
    var s = StatusDeriver.derive(f, model: DurationModel(), now: t0)
    XCTAssertEqual(s.phase, .attention)
    XCTAssertEqual(s.reason, "Порт 43140 зайнятий іншою бетою.")
    XCTAssertEqual(s.reasonDetail, "Зупини бету perf-bench.")
    f.snapshot?.lastErrorCode = "WORKER_REFUSED"
    f.workerExitReason = "RELEASE_WORKTREE_DEPENDENCIES_DIFFER"
    s = StatusDeriver.derive(f, model: DurationModel(), now: t0)
    XCTAssertEqual(s.reason, "Процес релізу відмовився стартувати.")
    XCTAssertEqual(s.reasonDetail, "RELEASE_WORKTREE_DEPENDENCIES_DIFFER")
  }

  func testAnOverriddenWaitIsNotAWait() {
    let events = journal(through("prepare") + [
      (1, "resource_wait", "prepare", ["reason": "RESOURCE_WAIT_OVERRIDDEN"])
    ])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 2), model: DurationModel(), now: at(2))
    XCTAssertEqual(s.phase, .running)
  }
}

final class VerdictTests: XCTestCase {
  func testTheVerdictIsAnnouncedAndOutlastedByAFailure() {
    var lines = through("beta_package") + [(0.1, "verdict_pending", nil, ["afterStepId": "readiness"]),
                                            (5, "step_started", "beta_package", [:])]
    var s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 6), model: DurationModel(), now: at(6))
    guard case .pending(let seconds?) = s.verdict else { return XCTFail("\(String(describing: s.verdict))") }
    // The rest of the beta build, its check, the rehearsal and readiness.
    XCTAssertEqual(seconds, 485 - 60 + 84 + 5 + 6, accuracy: 1)

    lines += [(20, "step_completed", "beta_package", ["durationMs": 900_000]),
              (21, "unattended_ready", nil, ["checks": ["format"]])]
    s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 22), model: DurationModel(), now: at(22))
    XCTAssertEqual(s.verdict, .go(at: at(21), oddsOutOfTen: 8))
    var seen = Set<String>()
    let due = Notices.due(Notices.facts(s, events: journal(lines), now: at(22)), seen: &seen, now: at(22))
    XCTAssertTrue(due.contains { $0.title == "Можна йти: реліз 1.8.1 далі сам" && $0.body.contains("готово ≈ о") })
    XCTAssertTrue(Wording.go(finish: "03:40", odds: 8).hasSuffix("готово ≈ о 03:40. Так доходили ≈ 8 релізів з 10."))
    XCTAssertEqual(Wording.odds(3), "Так доходили ≈ 3 релізи з 10.")
  }

  func testStayCarriesWhatToDo() {
    let lines = through("prepare") + [(1, "attention_needed", nil, [
      "code": "KEYS_MISSING", "reason": "Бракує ключа підпису.", "action": "Підключи диск із ключами."])]
    let s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 2), model: DurationModel(), now: at(2))
    XCTAssertEqual(s.verdict, .stay(action: "Підключи диск із ключами.", reason: "Бракує ключа підпису.", at: at(1)))
  }

  func testOldRunsHaveNoVerdict() {
    let s = StatusDeriver.derive(files(journal(through("prepare")), heartbeatAt: 1), model: DurationModel(), now: at(1))
    XCTAssertNil(s.verdict)
  }

  func testTheMorningLineSaysHowTheNightWent() {
    var lines = through("live_verify")
    lines += [(20, "step_started", "live_verify", [:]), (21, "step_completed", "live_verify", ["durationMs": 1]),
              (21, "run_completed", nil, [:])]
    let s = StatusDeriver.derive(files(journal(lines), state: "completed"), model: DurationModel(), now: at(400))
    let line = Notices.awaySummary(s, events: journal(lines), now: at(400))
    XCTAssertEqual(line?.title, "Поки тебе не було")
    XCTAssertTrue(line!.body.hasPrefix("Реліз 1.8.1 готовий на next о "))
    XCTAssertTrue(line!.body.hasSuffix(", без збоїв."))
  }
}

final class CloudMacTests: XCTestCase {
  /// The Mac built on GitHub (Severus, relspeed/hermione): a second cloud lane from the first second.
  private func run(
    through stepId: String, at minute: Double, model: DurationModel = DurationModel(),
    extra: [(Double, String, String?, [String: Any])] = []
  ) -> ReleaseStatus
  {
    var lines = through(stepId).map { line -> (Double, String, String?, [String: Any]) in
      line.1 == "step_started" ? (line.0, line.1, line.2, ["where": "mac", "load": "low"]) : line
    }
    lines.insert((0.1, "substep_started", "windows_smoke", ["substepId": "windows-ci", "where": "cloud", "load": "low"]), at: 1)
    lines.insert((0.1, "substep_started", "macos_package", ["substepId": "macos-ci", "where": "cloud", "load": "low"]), at: 2)
    lines += extra
    let events = journal(lines.sorted { $0.0 < $1.0 })
    return StatusDeriver.derive(files(events, heartbeatAt: minute), model: model, now: at(minute))
  }

  func testBothPlatformsBuildAsideAndTheVerdictWaitsForTheMac() {
    let s = run(through: "beta_package", at: 6, extra: [(5, "step_started", "beta_package", ["where": "mac", "load": "high"])])
    XCTAssertEqual(s.background, "Паралельно Windows і Mac збираються на GitHub")
    guard case .pending(let seconds)? = s.verdict else { return XCTFail("verdict should be pending: \(String(describing: s.verdict))") }
    // Not before the Mac lane has had its expected time since it started.
    XCTAssertGreaterThan(seconds!, StepCatalog.info("macos_package").typicalSeconds - 6 * 60 - 60)
  }

  func testTheMacStaysFreeWhileGitHubBuildsIt() {
    let s = run(
      through: "macos_package", at: 30,
      extra: [(25, "step_started", "macos_package", ["where": "cloud", "load": "low"])])
    XCTAssertEqual(s.stepTitle, "Збірка для Mac")
    XCTAssertEqual(s.detail, "Mac збирається на GitHub")
    XCTAssertNil(s.macBusy)
    XCTAssertTrue(s.macPlan.prefix(1).allSatisfy { $0.load == .low })
  }

  func testTheRunnerSaysWhereTheVerdictFell() {
    let s = run(
      through: "publish", at: 40,
      extra: [(39, "unattended_ready", nil, ["afterStepId": "macos_package"]), (39.5, "step_started", "publish", [:])])
    guard case .go? = s.verdict else { return XCTFail("verdict should be go: \(String(describing: s.verdict))") }
  }

  func testAFailedMacLaneIsNamed() {
    let s = run(
      through: "beta_package", at: 9,
      extra: [
        (5, "step_started", "beta_package", [:]),
        (8, "remote_failed", "macos_package", ["workflowRunId": 2, "error": ["code": "MACOS_CI_FAILED", "subject": "x"]])
      ])
    XCTAssertEqual(s.phase, .attention)
    XCTAssertEqual(s.reason, "Збірка Mac на GitHub не пройшла.")
  }

  // Severus, relspeed/runner 3bedb6e4: the Mac signs, notarizes and packages what GitHub built.
  private func sub(_ m: Double, _ type: String, _ id: String, _ place: String, _ load: String)
    -> (Double, String, String?, [String: Any])
  {
    (m, type, "macos_package", ["substepId": id, "where": place, "load": load])
  }

  func testTheMacStillHasItsSigningToDoAfterGitHub() {
    let tail = StepCatalog.laneTailSeconds["macos_package"]!
    let s = run(
      through: "macos_package", at: 28,
      extra: [
        sub(20, "substep_completed", "macos-ci", "cloud", "low"),
        (25, "step_started", "macos_package", ["where": "mac", "load": "medium"]),
        sub(25, "substep_started", "download-arm64", "mac", "low"),
        sub(26, "substep_completed", "download-arm64", "mac", "low"),
        sub(26, "substep_started", "sign-arm64", "mac", "medium"),
        sub(27, "substep_started", "notarize-app-arm64", "cloud", "low")
      ])
    XCTAssertEqual(s.detail, "Apple перевіряє збірку ARM")
    // Three of the tail's minutes are gone; the rest is still this step's, not a minute.
    XCTAssertGreaterThan(s.remainingSeconds ?? 0, tail - 3 * 60)
    XCTAssertEqual(s.macBusy?.stepId, "macos_package")
    XCTAssertEqual(s.macPlan.first?.load, .medium)
  }

  // Severus: in github mode the verdict waits for the Windows check and the Mac's GitHub build, not its signing.
  func testTheVerdictWaitsForTheMacBuildButNotItsSigning() {
    let s = run(
      through: "macos_package", at: 10,
      extra: [(9, "step_started", "macos_package", ["where": "mac", "load": "medium"])])
    guard case .pending(let seconds)? = s.verdict else { return XCTFail("verdict should be pending") }
    XCTAssertEqual(seconds!, StepCatalog.info("macos_package").typicalSeconds - 9.9 * 60, accuracy: 60)
  }

  func testTheVerdictCanComeWhileTheMacSigns() {
    let s = run(
      through: "macos_package", at: 30,
      extra: [
        sub(20, "substep_completed", "macos-ci", "cloud", "low"),
        (25, "step_started", "macos_package", ["where": "mac", "load": "medium"]),
        (25.5, "unattended_ready", nil, ["afterStepId": "windows_smoke"]),
        sub(26, "substep_started", "sign-arm64", "mac", "medium")
      ])
    guard case .go? = s.verdict else { return XCTFail("verdict should be go: \(String(describing: s.verdict))") }
    XCTAssertEqual(s.detail, "Підписую збірку ARM")
  }

  func testTheOldLocalBuildDoesNotStandForTheSigning() {
    var history = DurationModel()
    history.learn(from: journal([
      (0, "step_started", "macos_package", ["load": "high"]),
      sub(0, "substep_started", "package-mac-arm64", "mac", "high"),
      sub(20, "substep_completed", "package-mac-arm64", "mac", "high"),
      (20, "step_completed", "macos_package", ["durationMs": 1_200_000])
    ]))
    let s = run(
      through: "macos_package", at: 26, model: history,
      extra: [
        sub(20, "substep_completed", "macos-ci", "cloud", "low"),
        (25, "step_started", "macos_package", ["where": "mac", "load": "medium"])
      ])
    XCTAssertEqual(s.macPlan.first?.load, .medium)
    XCTAssertEqual(s.detail, "Підпис і перевірка в Apple")
  }

  func testALanedRunTeachesTheSigningTimeAndShape() {
    var history = DurationModel()
    for _ in 0..<3 {
      history.learn(from: journal([
        sub(0, "substep_started", "macos-ci", "cloud", "low"),
        sub(18, "substep_completed", "macos-ci", "cloud", "low"),
        (20, "step_started", "macos_package", ["where": "mac", "load": "medium"]),
        sub(20, "substep_started", "sign-arm64", "mac", "medium"),
        sub(22, "substep_started", "notarize-app-arm64", "cloud", "low"),
        sub(27, "substep_completed", "notarize-app-arm64", "cloud", "low"),
        sub(27, "substep_started", "seal-app-arm64", "mac", "medium"),
        sub(28, "substep_completed", "seal-app-arm64", "mac", "medium"),
        sub(28, "substep_completed", "sign-arm64", "mac", "medium"),
        (30, "step_completed", "macos_package", ["durationMs": 600_000])
      ]))
    }
    XCTAssertTrue(history.laned.contains("macos_package"))
    XCTAssertEqual(history.expectedTail("macos_package"), 600)
    // Apple's five minutes inside sign-arm64 leave the Mac free.
    XCTAssertEqual(history.profiles["macos_package"], [
      MacSegment(load: .medium, seconds: 120), MacSegment(load: .low, seconds: 300), MacSegment(load: .medium, seconds: 180)
    ])
  }

  // Severus, 3634e5a1: the runner says where each architecture's app is processed.
  private func scratch(_ m: Double, _ target: String, _ place: String) -> (Double, String, String?, [String: Any]) {
    (m, "macos_scratch", "macos_package", ["target": target, "where": place])
  }

  func testTheInternalDiskShortensTheSigning() {
    func left(_ place: String?) -> Double {
      let said = place.map { [scratch(25, "macos-arm64", $0), scratch(25, "macos-x64", $0)] } ?? []
      return run(
        through: "macos_package", at: 26,
        extra: [
          sub(20, "substep_completed", "macos-ci", "cloud", "low"),
          (25, "step_started", "macos_package", ["where": "mac", "load": "medium"])
        ] + said
      ).remainingSeconds ?? 0
    }
    let saves = StepCatalog.internalDiskSavesSeconds["macos_package"]!
    XCTAssertEqual(left("release") - left("internal"), saves, accuracy: 1)
    // Until the runner says, LaCie: what every run before 3634e5a1 used.
    XCTAssertEqual(left(nil), left("release"), accuracy: 1)
  }

  func testOneArchitectureOnLaCieMakesTheWholeStepSlow() {
    let events = journal([scratch(1, "macos-arm64", "internal"), scratch(1, "macos-x64", "release")])
    XCTAssertEqual(ScratchPlace.of(events, step: "macos_package"), .releaseFolder)
    // The image's own place does not decide.
    let image = journal([
      scratch(1, "macos-arm64", "internal"),
      (1, "macos_scratch", "macos_package", ["target": "macos-arm64", "where": "release", "part": "image"])
    ])
    XCTAssertEqual(ScratchPlace.of(image, step: "macos_package"), .internalDisk)
  }

  func testEachDiskLearnsItsOwnSigningTime() {
    func laned(_ minutes: Double, _ said: [(Double, String, String?, [String: Any])]) -> [JournalEvent] {
      journal([
        sub(0, "substep_started", "macos-ci", "cloud", "low"),
        sub(18, "substep_completed", "macos-ci", "cloud", "low"),
        (20, "step_started", "macos_package", ["where": "mac", "load": "medium"])
      ] + said + [(20 + minutes, "step_completed", "macos_package", ["durationMs": minutes * 60_000])])
    }
    var history = DurationModel()
    history.learn(from: laned(25, []))
    XCTAssertEqual(history.expectedTail("macos_package", on: .internalDisk), StepCatalog.laneTail("macos_package", on: .internalDisk))
    history.learn(from: laned(8, [scratch(20, "macos-arm64", "internal"), scratch(20, "macos-x64", "internal")]))
    XCTAssertEqual(history.expectedTail("macos_package", on: .releaseFolder), 25 * 60)
    XCTAssertEqual(history.expectedTail("macos_package", on: .internalDisk), 8 * 60)
    // Before the run says where it works: where the latest one did.
    XCTAssertEqual(history.expectedTail("macos_package"), 8 * 60)
  }
}

final class ClauseTests: XCTestCase {
  func testAClauseIsCutAtAWordAndSaysSo() {
    let reason = "Перевірка Windows на GitHub не пройшла: тест не відформатовано."
    XCTAssertEqual(Wording.clause(reason), "перевірка Windows на GitHub не пройшла")
    XCTAssertEqual(Wording.clause(reason, characters: 28), "перевірка Windows на GitHub…")
    XCTAssertEqual(Wording.clause("Збій мережі."), "збій мережі")
  }

  func testEveryReasonTheMonitorWritesFitsOneRedLine() {
    XCTAssertEqual(Wording.brief("Перевірка Windows на GitHub не пройшла: тест не відформатовано."), "Windows на GitHub не пройшла")
    XCTAssertEqual(Wording.brief("Збірка Mac на GitHub не пройшла."), "Mac на GitHub не пройшла")
    let subjects = [
      "is running on port 43140", "No verified packaged runtime", "Promotion check against beta", "lockfile",
      "config/keys/x.pem", "watch-github-run", "ECONNRESET", "timed out", "something else"
    ]
    for subject in subjects {
      for step in StepCatalog.order {
        let brief = Wording.brief(Wording.failure(stepId: step, code: nil, subject: subject))
        XCTAssertLessThanOrEqual(brief.count, 30, brief)
        XCTAssertFalse(brief.hasSuffix("…"), brief)
      }
    }
    for reason in ["Процес релізу відмовився стартувати.", "Реліз зупинився.", "Процес релізу зупинився й нічого не пояснив.",
                   "Від процесу релізу немає звістки 25 хв.", "Збій мережі.", "Реліз скасовано."] {
      XCTAssertLessThanOrEqual(Wording.brief(reason).count, 30, reason)
      XCTAssertFalse(Wording.brief(reason).hasSuffix("…"), reason)
    }
  }
}

final class MacBusyTests: XCTestCase {
  func testTheMacIsBusyThroughItsBuild() {
    let events = journal(through("macos_package") + [(10, "step_started", "macos_package", [:])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 20), model: DurationModel(), now: at(20))
    XCTAssertEqual(s.macPlan.first, MacSegment(load: .high, seconds: 1341 - 600))
    XCTAssertEqual(s.macPlan.reduce(0) { $0 + $1.seconds }, s.remainingSeconds!, accuracy: 1)
    XCTAssertEqual(Wording.macBusy(s.macBusy), "Mac зайнятий ~12 хв (Mac-збірка)")
  }

  func testNothingIsSaidWhileEverythingNearIsInTheCloud() {
    let events = journal(through("windows_smoke") + [(10, "step_started", "windows_smoke", [:])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 20), model: DurationModel(), now: at(20))
    XCTAssertNil(s.macBusy, "the Mac build is 42 min away")
    // Five minutes before the Windows check ends, the Mac build is near enough to mention.
    let late = at(10 + (3106.0 - 300) / 60)
    let soon = StatusDeriver.derive(files(events, heartbeatAt: 60), model: DurationModel(), now: late)
    XCTAssertEqual(Wording.macBusy(soon.macBusy), "За ~5 хв Mac буде зайнятий ~22 хв (Mac-збірка)")
  }
}

final class LoadLearningTests: XCTestCase {
  func testMeasuredLoadReplacesTheJudgement() {
    var model = DurationModel()
    XCTAssertEqual(model.load("deploy"), .high)
    model.learn(from: journal([
      (0, "resource_sample", "deploy", ["cpuPercent": 10, "memoryPressure": "normal"]),
      (1, "resource_sample", "deploy", ["cpuPercent": 30, "memoryPressure": "normal"]),
      (2, "resource_sample", "deploy", ["cpuPercent": 12, "memoryPressure": "normal"])
    ]))
    XCTAssertEqual(model.load("deploy"), .low)
    // "warn" is this Mac's everyday state; only "critical" makes a step heavy.
    let line = #"{"schemaVersion":1,"sampledAt":"2026-12-07T23:10:30.000Z","stepId":"readiness","substepId":null,"state":"running","load1":6.41,"cpuPercent":5,"memoryPressure":"PRESSURE"}"#
    let warn = Array(repeating: line.replacingOccurrences(of: "PRESSURE", with: "warn"), count: 3).joined(separator: "\n")
    model.learn(from: RunFileReader.parseResources(warn))
    XCTAssertEqual(model.load("readiness"), .low)
    let critical = Array(repeating: line.replacingOccurrences(of: "PRESSURE", with: "critical"), count: 9)
      .joined(separator: "\n")
    model.learn(from: RunFileReader.parseResources(critical))
    XCTAssertEqual(model.load("readiness"), .high)
  }
}

final class RelspeedRunnerTests: XCTestCase {
  /// The relspeed runner: Windows before the Mac build, loads declared on
  /// every step, the verdict after the Windows check.
  private func started(_ id: String, _ minute: Double, load: String) -> (Double, String, String?, [String: Any]) {
    (minute, "step_started", id, ["where": "mac", "load": load])
  }

  func testTheVerdictIsDueWhenWindowsIsChecked() {
    var lines = through("windows_smoke")
    lines.append(started("windows_smoke", 10, load: "low"))
    let s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 11), model: DurationModel(), now: at(11))
    guard case .pending(let seconds?) = s.verdict else { return XCTFail("\(String(describing: s.verdict))") }
    XCTAssertEqual(seconds, 3106 - 60, accuracy: 1)
    XCTAssertEqual(s.stageLine, "Етап 8 з 15 · Перевірка Windows")
  }

  func testPhaseOneTroubleSaysStayUntilTheRunMovesAgain() {
    var lines = through("beta_package") + [started("beta_package", 5, load: "high")]
    lines.append((8, "attention_needed", nil, [
      "code": "WINDOWS_RED", "reason": "Збірка Windows не пройшла.", "action": "Не йди: агент виправляє форматування.",
      "stepId": "windows_smoke", "phase": 1]))
    var s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 9), model: DurationModel(), now: at(9))
    guard case .stay = s.verdict else { return XCTFail("\(String(describing: s.verdict))") }
    lines.append((20, "remote_retry", "windows_smoke", ["workflowRunId": 2]))
    s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 21), model: DurationModel(), now: at(21))
    guard case .pending = s.verdict else { return XCTFail("\(String(describing: s.verdict))") }
  }

  func testPhaseTwoTroubleUsesTheRunnersOwnWords() {
    var lines = through("macos_package") + [started("macos_package", 10, load: "high")]
    lines.append((30, "step_failed", "macos_package", ["error": ["code": "GATE_FAILED", "subject": "notarytool: 401"]]))
    lines.append((30.1, "attention_needed", nil, [
      "reason": "Apple не прийняла збірку на перевірку.", "action": "Онови пароль застосунку в Apple ID.",
      "stepId": "macos_package", "phase": 2]))
    let s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 31), model: DurationModel(), now: at(31))
    XCTAssertEqual(s.phase, .attention)
    XCTAssertEqual(s.reason, "Apple не прийняла збірку на перевірку.")
    XCTAssertEqual(s.action, "Онови пароль застосунку в Apple ID.")
  }

  func testAMacBuildLendsItsNotarizationWaitToTheCloud() {
    var history = DurationModel()
    let sub = { (m: Double, type: String, id: String, place: String, load: String) -> (Double, String, String?, [String: Any]) in
      (m, type, "macos_package", ["substepId": id, "where": place, "load": load])
    }
    history.learn(from: journal([
      (0, "step_started", "macos_package", ["load": "high"]),
      sub(0, "substep_started", "package-mac-arm64", "mac", "high"),
      sub(10, "substep_completed", "package-mac-arm64", "mac", "high"),
      sub(10, "substep_started", "notarize-app-arm64", "cloud", "low"),
      sub(15, "substep_completed", "notarize-app-arm64", "cloud", "low"),
      sub(15, "substep_started", "seal-app-arm64", "mac", "medium"),
      sub(17, "substep_completed", "seal-app-arm64", "mac", "medium"),
      (17, "step_completed", "macos_package", ["durationMs": 1_020_000])
    ]))
    XCTAssertEqual(history.profiles["macos_package"], [
      MacSegment(load: .high, seconds: 600), MacSegment(load: .low, seconds: 300), MacSegment(load: .medium, seconds: 120)
    ])
    let lines = through("macos_package") + [started("macos_package", 10, load: "high")]
    let s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 21), model: history, now: at(21))
    // 1341 s expected, 660 s gone: the shape continues from 49 % of the way,
    // and the 681 s left take its remaining proportions.
    let skip = 660.0 / 1341 * 1020
    let left = [600 - skip, 300, 120]
    let share = 681.0
    XCTAssertEqual(s.macPlan.map(\.load).prefix(3), [.high, .low, .medium])
    for (segment, seconds) in zip(s.macPlan, left) {
      XCTAssertEqual(segment.seconds, share * seconds / left.reduce(0, +), accuracy: 0.5)
    }
  }

  func testOverlappingArchitecturesKeepTheMacBusy() {
    var history = DurationModel()
    let sub = { (m: Double, type: String, id: String, place: String, load: String) -> (Double, String, String?, [String: Any]) in
      (m, type, "macos_package", ["substepId": id, "where": place, "load": load])
    }
    history.learn(from: journal([
      (0, "step_started", "macos_package", ["load": "high"]),
      sub(0, "substep_started", "package-mac-arm64", "mac", "high"),
      sub(10, "substep_completed", "package-mac-arm64", "mac", "high"),
      sub(10, "substep_started", "notarize-app-arm64", "cloud", "low"),
      sub(10, "substep_started", "package-mac-x64", "mac", "high"),
      sub(14, "substep_completed", "notarize-app-arm64", "cloud", "low"),
      sub(20, "substep_completed", "package-mac-x64", "mac", "high"),
      sub(20, "substep_started", "notarize-app-x64", "cloud", "low"),
      sub(24, "substep_completed", "notarize-app-x64", "cloud", "low"),
      (24, "step_completed", "macos_package", ["durationMs": 1_440_000])
    ]))
    // Busy for the whole 20 min the two builds share, then free while Apple checks x64.
    XCTAssertEqual(history.profiles["macos_package"], [
      MacSegment(load: .high, seconds: 1200), MacSegment(load: .low, seconds: 240)
    ])
  }

}

final class AdvisoryTests: XCTestCase {
  func testAChannelWarningIsANoteNotAStop() {
    let lines = through("prepare") + [
      (0.5, "step_started", "preflight", ["load": "low"]),
      (0.6, "attention_needed", nil, ["code": "native-updates", "reason": "Автооновлення macOS цього разу не піде.",
        "action": "Увімкни його наступним релізом.", "stepId": "preflight", "phase": 1])
    ]
    let s = StatusDeriver.derive(files(journal(lines), heartbeatAt: 2), model: DurationModel(), now: at(2))
    XCTAssertEqual(s.phase, .running)
    XCTAssertEqual(s.advisories.map(\.code), ["native-updates"])
    guard case .pending = s.verdict else { return XCTFail("a note is not a reason to stay: \(String(describing: s.verdict))") }
  }
}

final class LocatorTests: XCTestCase {
  /// Chо's runner (scripts/lib/release/release-mode.mjs writeCurrentRelease) writes
  /// `<runnerRoot>/current-release.json` and the machine-wide pointer, both with `runDirectory`.
  func testBothPointersOfTheNewRunnerAreFollowed() throws {
    let fm = FileManager.default
    let base = fm.temporaryDirectory.appendingPathComponent("locator-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: base) }
    func run(_ path: String) throws -> URL {
      let directory = base.appendingPathComponent(path, isDirectory: true)
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      try Data("{}\n".utf8).write(to: directory.appendingPathComponent("snapshot.json"))
      return directory
    }
    let root = base.appendingPathComponent("root")
    let old = try run("root/00000000-0000-4000-8000-000000000001")
    let elsewhere = try run("sandbox/00000000-0000-4000-8000-000000000002")
    let global = base.appendingPathComponent("release-current.json")
    let locator = RunLocator(roots: [root.path], globalPointer: global)
    XCTAssertEqual(locator.runDirectories().map(\.lastPathComponent), [old.lastPathComponent])

    try JSONSerialization.data(withJSONObject: [
      "schemaVersion": 1, "runId": elsewhere.lastPathComponent, "runDirectory": elsewhere.path
    ]).write(to: root.appendingPathComponent("current-release.json"))
    XCTAssertTrue(locator.runDirectories().map(\.path).contains(elsewhere.path))
    try fm.removeItem(at: root.appendingPathComponent("current-release.json"))

    try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "runDirectory": elsewhere.path]).write(to: global)
    XCTAssertTrue(locator.runDirectories().map(\.path).contains(elsewhere.path))

    // A completed run's pointer lingers until `expiresAt`; past it, it points nowhere.
    let past = ISODate.fractional.string(from: Date().addingTimeInterval(-60))
    let future = ISODate.fractional.string(from: Date().addingTimeInterval(600))
    for (expires, followed) in [(past, false), (future, true)] {
      try JSONSerialization.data(withJSONObject: [
        "schemaVersion": 1, "runDirectory": elsewhere.path, "state": "completed", "expiresAt": expires
      ]).write(to: global)
      XCTAssertEqual(locator.pointedDirectories().map(\.path).contains(elsewhere.path), followed, expires)
      XCTAssertEqual(locator.globalPointedDirectory()?.path == elsewhere.path, followed, expires)
    }
  }
}

final class AloneReadTests: XCTestCase {
  /// The poll's read: one run and its own runner root, history cached between refreshes.
  func testARunIsReadWithItsSiblingsAsHistory() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("alone-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: root) }
    func write(_ id: String, lines: [(Double, String, String?, [String: Any])]) throws -> URL {
      let directory = root.appendingPathComponent(id, isDirectory: true)
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      let text = lines.enumerated().map { index, line -> String in
        var payload = line.3
        if let step = line.2 { payload["stepId"] = step }
        let event: [String: Any] = [
          "schemaVersion": 1, "runId": id, "sequence": index + 1, "type": line.1, "payload": payload,
          "timestamp": ISODate.fractional.string(from: Date().addingTimeInterval(line.0 * 60))
        ]
        return String(data: try! JSONSerialization.data(withJSONObject: event), encoding: .utf8)!
      }.joined(separator: "\n")
      try Data((text + "\n").utf8).write(to: directory.appendingPathComponent("journal.ndjson"))
      return directory
    }
    // Five earlier runs whose preparation took 10 minutes: enough to replace the fallback.
    for n in 0..<5 {
      _ = try write("00000000-0000-4000-8000-00000000000\(n)", lines: [
        (-600, "step_started", "prepare", [:]), (-590, "step_completed", "prepare", ["durationMs": 600_000])
      ])
    }
    let current = try write("00000000-0000-4000-8000-000000000009", lines: [
      (-1, "worker_started", nil, ["pid": 1]), (-0.5, "step_started", "prepare", [:])
    ])
    let engine = MonitorEngine(locator: RunLocator(roots: [], globalPointer: URL(fileURLWithPath: "/dev/null")))
    let reading = engine.read(directory: current, now: Date(), historyEvery: 600)
    XCTAssertEqual(reading.status.stepTitle, StepCatalog.info("prepare").title)
    XCTAssertEqual(engine.history(except: current).expectedSeconds("prepare"), 600, accuracy: 1)
  }
}

final class QualificationTests: XCTestCase {
  // Voldemort, relspeed/qualify: state.json schemaVersion 1.
  private func state(_ phases: String, updated: Double, result: String = "null") -> QualificationState? {
    let json = """
      {"schemaVersion":1,"sha":"\(String(repeating: "a", count: 40))","updatedAt":"\(ISODate.fractional.string(from: at(updated)))",
       "walker":{"pid":7,"startedAt":"\(ISODate.fractional.string(from: at(0)))"},"phases":{\(phases)},"result":\(result)}
      """
    return QualificationState.parse(Data(json.utf8))
  }
  private func phase(_ id: String, _ status: String, started: Double? = nil, expected: Double = 600, extra: String = "") -> String {
    let start = started.map { ",\"startedAt\":\"\(ISODate.fractional.string(from: at($0)))\"" } ?? ""
    return "\"\(id)\":{\"status\":\"\(status)\",\"expectedSeconds\":\(expected)\(start)\(extra)}"
  }

  func testARunningQualificationSaysWhichPhaseAndHowLong() {
    // Keys out of order on purpose: the phases keep the qualification's own order.
    let s = state([phase("trust", "pending", expected: 480), phase("open", "done"), phase("build", "running", started: 10)]
      .joined(separator: ","), updated: 15)!
    XCTAssertEqual(s.phases.map(\.id), ["open", "build", "trust"])
    let q = Qualification.from(s, run: "initial", now: at(15))
    XCTAssertEqual(q.outcome, .running)
    XCTAssertEqual(q.phaseNumber, 2)
    XCTAssertEqual(q.remainingSeconds!, 300 + 480, accuracy: 1)
    XCTAssertEqual(Wording.qualification(q), "Перевірка автооновлення · 2/3 · ≈ 15 хв")
  }

  func testAPhaseWaitingForAPortIsSaid() {
    let s = state([phase("open", "done"), phase("local", "pending", extra: ",\"waiting\":\"чекаю порт 43140\"")]
      .joined(separator: ","), updated: 5)!
    let q = Qualification.from(s, run: nil, now: at(5))
    XCTAssertEqual(q.outcome, .waiting("чекаю порт 43140"))
    XCTAssertTrue(q.isActive)
  }

  func testNoPulseForTwoMinutesMeansTheProcessDied() {
    let s = state(phase("build", "running", started: 1), updated: 5)!
    let q = Qualification.from(s, run: nil, now: at(8))
    XCTAssertEqual(q.outcome, .stopped)
    XCTAssertTrue(q.isAlarm)
  }

  func testEveryExitCodeHasItsWord() {
    let phases = [phase("open", "done"), phase("trust", "failed", extra: ",\"error\":\"TRUST_PACKAGE_UNSIGNED\""),
                  phase("record", "done"), phase("cleanup", "done")].joined(separator: ",")
    let cases: [(Int, Qualification.Outcome)] = [(0, .recorded), (2, .needsPackages), (1, .failed), (3, .rejected), (143, .interrupted)]
    for (code, outcome) in cases {
      let s = state(phases, updated: 30, result: "{\"exitCode\":\(code),\"at\":\"\(ISODate.fractional.string(from: at(30)))\",\"reason\":\"trust: TRUST_PACKAGE_UNSIGNED\"}")!
      let q = Qualification.from(s, run: "packages", now: at(90))
      XCTAssertEqual(q.outcome, outcome, "exit \(code)")
      XCTAssertFalse(q.isActive)
      XCTAssertLessThanOrEqual(Wording.qualification(q).count, 40, Wording.qualification(q))
    }
    XCTAssertLessThanOrEqual(Wording.qualification(Qualification(
      run: nil, outcome: .waiting("чекаю порт 43140 на цьому Mac"), phaseNumber: 6, phaseCount: 10, phaseId: "local")).count, 46)
  }

  func testAPartialRunIsNotARecord() {
    let s = state([phase("open", "done"), phase("record", "pending")].joined(separator: ","), updated: 3,
      result: "{\"exitCode\":0,\"at\":\"\(ISODate.fractional.string(from: at(3)))\",\"reason\":\"the phases asked for are done\"}")!
    XCTAssertEqual(Qualification.from(s, run: nil, now: at(4)).outcome, .partial)
  }

  func testTheSlowMacPathIsANote() {
    let base = [
      (0.1, "substep_started", "macos_package", ["substepId": "macos-ci", "where": "cloud", "load": "low"] as [String: Any]),
      (0.2, "substep_completed", "macos_package", ["substepId": "macos-ci", "where": "cloud", "load": "low"]),
      (10, "step_started", "macos_package", ["where": "mac", "load": "medium"])
    ]
    let fast = StatusDeriver.derive(files(journal((through("macos_package") + base).sorted { $0.0 < $1.0 }), heartbeatAt: 11),
      model: DurationModel(), now: at(11))
    let slowLines = through("macos_package") + base + [
      (10.1, "macos_scratch", "macos_package", ["target": "macos-arm64", "where": "release", "reason": "internal disk has 3 GB free"])
    ]
    let slow = StatusDeriver.derive(files(journal(slowLines.sorted { $0.0 < $1.0 }), heartbeatAt: 11), model: DurationModel(), now: at(11))
    // The base time is the slow path's already: a note, not more minutes.
    XCTAssertEqual(slow.remainingSeconds!, fast.remainingSeconds!, accuracy: 1)
    XCTAssertEqual(slow.advisories.last?.code, "MACOS_SCRATCH_SLOW")
    XCTAssertEqual(slow.advisories.last?.action, "Причина: на внутрішньому диску замало місця")
    XCTAssertNil(slow.phase == .attention ? "" : nil)
  }

  // Severus, 7ac45487: the second target waits up to 6 min for the first's room.
  private func roomLines(_ more: [(Double, String, String?, [String: Any])]) -> ReleaseStatus {
    let lines = through("macos_package") + [
      (0.1, "substep_started", "macos_package", ["substepId": "macos-ci", "where": "cloud", "load": "low"] as [String: Any]),
      (0.2, "substep_completed", "macos_package", ["substepId": "macos-ci", "where": "cloud", "load": "low"]),
      (10, "step_started", "macos_package", ["where": "mac", "load": "medium"]),
      (10.1, "macos_scratch", "macos_package", ["target": "macos-arm64", "where": "internal", "freeBytes": 9e9, "neededBytes": 4e9]),
      (10.2, "substep_started", "macos_package", ["substepId": "sign-arm64", "where": "mac", "load": "medium"]),
      (11, "substep_started", "macos_package", ["substepId": "notarize-app-arm64", "where": "cloud", "load": "low"]),
      (11.1, "macos_scratch_waiting", "macos_package",
       ["target": "macos-x64", "for": ["macos-arm64"], "freeBytes": 5.3e9, "neededBytes": 4e9, "limitMs": 360_000])
    ] + more
    return StatusDeriver.derive(files(journal(lines.sorted { $0.0 < $1.0 }), heartbeatAt: 18), model: DurationModel(), now: at(18))
  }

  func testAnArchitectureWaitingForRoomIsSaidWhileAppleChecksTheOther() {
    let waiting = roomLines([])
    XCTAssertEqual(waiting.detail, "Intel чекає, поки ARM звільнить диск")
    XCTAssertNotEqual(waiting.phase, .attention)
    // Room given: it signs on the internal disk.
    let going = roomLines([
      (14, "macos_scratch", "macos_package", ["target": "macos-x64", "where": "internal", "waitedMs": 174_000]),
      (14.1, "substep_started", "macos_package", ["substepId": "sign-x64", "where": "mac", "load": "medium"])
    ])
    XCTAssertEqual(going.detail, "Підписую збірку Intel")
    XCTAssertFalse(going.advisories.contains { $0.code == "MACOS_SCRATCH_SLOW" })
  }

  func testAWaitThatRanOutSaysWhyInTheOwnersWords() {
    let s = roomLines([
      (17.1, "macos_scratch", "macos_package",
       ["target": "macos-x64", "where": "release", "freeBytes": 5.3e9, "neededBytes": 4e9, "promisedBytes": 1.5e9, "waitedMs": 360_000,
        "reason": "the internal disk has 5.3 GB free; waited 360 s for macos-arm64 to give its room back"])
    ])
    XCTAssertEqual(s.detail, "Apple перевіряє збірку ARM")
    XCTAssertEqual(
      s.advisories.last?.action, "Причина: на внутрішньому диску лише 3,8 ГБ вільно для збірки Intel; вона чекала місця 6 хв")
  }

  func testTheReleaseShowsItsQualificationAndARefusalIsLoud() {
    let events = journal(through("publish") + [
      (0.2, "qualification_started", nil, ["run": "initial", "stateFile": "/q/state.json", "pid": 9])
    ].sorted { $0.0 < $1.0 })
    var f = files(events, heartbeatAt: 20)
    f.qualification = state(phase("trust", "failed"), updated: 19,
      result: "{\"exitCode\":3,\"at\":\"\(ISODate.fractional.string(from: at(19)))\",\"reason\":\"x\"}")
    let s = StatusDeriver.derive(f, model: DurationModel(), now: at(20))
    XCTAssertEqual(s.qualification?.outcome, .rejected)
    XCTAssertEqual(s.qualification?.run, "initial")
    XCTAssertEqual(RunFileReader.qualificationFile(events, dir)?.path, "/q/state.json")
    let notice = Notices.facts(s, events: events, now: at(20)).first { $0.key.contains(":qualification:") }
    XCTAssertEqual(notice?.title, "Автооновлення не пройшло перевірку")
    XCTAssertTrue(notice?.isLoud ?? false)
  }
}

final class QualificationLifeTests: XCTestCase {
  private var root: URL!
  override func setUp() {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("qlife-\(UUID().uuidString)")
    try! FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }
  override func tearDown() { try? FileManager.default.removeItem(at: root) }

  private func write(_ name: String, _ text: String) { try! text.write(to: root.appendingPathComponent(name), atomically: true, encoding: .utf8) }
  private func iso(_ m: Double) -> String { ISODate.fractional.string(from: at(m)) }

  func testAnExpiredPointerLivesWhileItsQualificationRuns() {
    write("journal.ndjson", """
      {"type":"qualification_started","timestamp":"\(iso(0))","sequence":1,"payload":{"run":"packages","stateFile":"q/state.json","pid":4}}
      """ + "\n")
    try! FileManager.default.createDirectory(at: root.appendingPathComponent("q"), withIntermediateDirectories: true)
    let pointer: [String: Any] = ["runDirectory": root.path, "state": "completed", "expiresAt": iso(10)]
    write("q/state.json", """
      {"schemaVersion":1,"updatedAt":"\(iso(59.5))","phases":{"local":{"status":"running","expectedSeconds":3600}},"result":null}
      """)
    XCTAssertTrue(RunLocator.live(pointer, now: at(60), directory: root))
    // Ended an hour ago: gone with its pointer.
    write("q/state.json", """
      {"schemaVersion":1,"updatedAt":"\(iso(0))","phases":{},"result":{"exitCode":0,"at":"\(iso(0))"}}
      """)
    XCTAssertFalse(RunLocator.live(pointer, now: at(60), directory: root))
    XCTAssertTrue(RunLocator.live(pointer, now: at(5), directory: root))
  }

  func testTheFirstRunWaitingForPackagesIsNoNews() {
    let events = journal(through("publish") + [
      (0.2, "qualification_started", nil, ["run": "initial", "stateFile": "/q/state.json"])
    ].sorted { $0.0 < $1.0 })
    var f = files(events, heartbeatAt: 20)
    f.qualification = QualificationState(updatedAt: at(19), phases: [],
      result: QualificationState.Result(exitCode: 2, at: at(19), reason: nil))
    let s = StatusDeriver.derive(f, model: DurationModel(), now: at(20))
    XCTAssertEqual(s.qualification?.outcome, .needsPackages)
    XCTAssertFalse(Notices.facts(s, events: events, now: at(20)).contains { $0.key.contains(":qualification:") })
  }

  func testASkippedQualificationIsANote() {
    let events = journal(through("prepare") + [(0.5, "qualification_skipped", nil, ["run": "initial", "reason": "remote-disallowed"])])
    let s = StatusDeriver.derive(files(events, heartbeatAt: 1), model: DurationModel(), now: at(1))
    XCTAssertEqual(s.advisories.last?.reason, "Перевірки автооновлення не буде: запуск на GitHub не дозволено.")
  }
}
