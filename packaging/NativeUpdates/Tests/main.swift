import Foundation
import Darwin
// Isolated native boundary checks; invoked by the probe, never by a production host.
var checks = 0
func check(_ condition: @autoclosure () -> Bool, _ message: String) throws {
  checks += 1
  if !condition() { throw NSError(domain: "SotyNativeUpdateProbe", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
}
let root = FileManager.default.temporaryDirectory.appendingPathComponent("soty-native-probe-\(UUID().uuidString)")
defer { try? FileManager.default.removeItem(at: root) }
do {
  let fixtureBundleId = NativeUpdateBuildPolicy.fixtureBundleId!
  let fixtureSupport = NativeUpdateBuildPolicy.fixtureSupportDirectory!
  let profileID = "10000000-0000-4000-8000-000000000001"
  let profileInfo: [String: Any] = ["SotyUpdateFixtureProfile": profileID,
    "SotyUpdateFixtureOrigin": "http://127.0.0.1:43141", "SotyNativeUpdatesEnabled": true,
    "CFBundleIdentifier": fixtureBundleId]
  let expectedProfile = "\(fixtureSupport) Updates \(profileID)"
  for _ in 1...3 {
    let name = try NativeUpdateFixtureProfile.supportDirectoryName(base: fixtureSupport, channel: "beta", info: profileInfo)
    try check(name == expectedProfile, "sealed A/B/C profile survives a new host without environment")
  }
  for (base, channel) in [("Soty", "stable"), (fixtureSupport, "beta"), ("Soty Dev", "development")] {
    let name = try NativeUpdateFixtureProfile.supportDirectoryName(base: base, channel: channel, info: [:])
    try check(name == base, "ordinary profile unchanged")
  }
  for mutation in ["missing", "path", "production", "disabled", "remote", "bundle"] {
    var info = profileInfo
    var channel = "beta"
    if mutation == "missing" { info.removeValue(forKey: "SotyUpdateFixtureProfile") }
    if mutation == "path" { info["SotyUpdateFixtureProfile"] = "../Soty" }
    if mutation == "production" { channel = "stable" }
    if mutation == "disabled" { info["SotyNativeUpdatesEnabled"] = false }
    if mutation == "remote" { info["SotyUpdateFixtureOrigin"] = "https://example.com" }
    if mutation == "bundle" { info["CFBundleIdentifier"] = "com.wishly" }
    var refused = false
    do { _ = try NativeUpdateFixtureProfile.supportDirectoryName(base: fixtureSupport, channel: channel, info: info) }
    catch { refused = true }
    try check(refused, "invalid fixture cannot fall back to normal beta")
  }
  let production = "https://soty.example/.well-known/wishly/stable.json"
  let next = "https://next.soty.example/.well-known/wishly/stable.json"
  let channelInfo: [String: Any] = ["SotyUpdateManifestURL": production, "SotyUpdateNextManifestURL": next]
  let pick = { (channel: String, info: [String: Any], preference: Any?) in
    NativeUpdateManifestChannel.manifestURL(channel: channel, fixtureOrigin: nil, info: info, preference: preference)
  }
  try check(pick("stable", channelInfo, nil) == production, "production is the default channel")
  try check(pick("stable", channelInfo, "next") == next, "a Mac opts into next at runtime")
  for preference in ["Next", "beta", "https://evil.example/.well-known/wishly/stable.json", 1, true] as [Any] {
    try check(pick("stable", channelInfo, preference) == production, "unknown channel keeps production")
  }
  for damaged in ["http://next.soty.example/.well-known/wishly/stable.json", "https://next.soty.example/other.json",
    "https://next.soty.example/.well-known/wishly/stable.json?x=1", "https://u@next.soty.example/.well-known/wishly/stable.json",
    "https://next.soty.example:8443/.well-known/wishly/stable.json", production] {
    var info = channelInfo; info["SotyUpdateNextManifestURL"] = damaged
    try check(pick("stable", info, "next") == production, "only the exact baked next manifest is reachable")
  }
  try check(pick("stable", ["SotyUpdateManifestURL": production], "next") == production, "a build without next keeps production")
  try check(pick("beta", channelInfo, "next") == production, "beta never follows the next opt-in")
  try check(NativeUpdateManifestChannel.manifestURL(channel: "beta", fixtureOrigin: "http://127.0.0.1:43141", info: channelInfo, preference: "next") == "http://127.0.0.1:43141/stable.json", "fixture beta keeps its loopback manifest")
  let profiles = root.appendingPathComponent("profiles")
  try NativeUpdateFixtureProfile.prepareDirectory(root: profiles, name: expectedProfile)
  let alias = profiles.appendingPathComponent("\(fixtureSupport) Updates alias")
  try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: profiles.appendingPathComponent(expectedProfile))
  var unsafeProfile = false
  do { try NativeUpdateFixtureProfile.prepareDirectory(root: profiles, name: alias.lastPathComponent) }
  catch { unsafeProfile = true }
  try check(unsafeProfile, "fixture directory cannot alias owner data")
  let store = try NativeUpdateReceiptStore(directory: root)
  var state = try store.load()
  let identity = state.installationId
  try check(UUID(uuidString: identity) != nil, "installation identity")
  for sequence in 1...40 { state.revision = sequence; state.receiptSequence = sequence; try store.save(state) }
  let restored = try store.load()
  try check(restored.revision == 40 && restored.installationId == identity, "durable native state")
  let history = try store.history()
  try check(history.count == 32, "bounded native history")
  var locked = false
  do { _ = try NativeUpdateReceiptStore(directory: root) } catch { locked = true }
  try check(locked, "one native writer")
  try Data("{truncated".utf8).write(to: root.appendingPathComponent("native.json"))
  var refused = false
  do { _ = try store.load() } catch { refused = true }
  try check(refused, "corrupt receipt cannot become idle")
  try store.preserveDamagedReceipt()
  let files = try FileManager.default.contentsOfDirectory(atPath: root.path)
  try check(files.contains(where: { $0.hasPrefix("native-corrupt-") }), "corrupt evidence retained")
  state.stage = "preparing"
  try check(NativeUpdateRecovery.decide(state: state, buildId: "a", revision: "a", committedWorkload: false) == .prepareAgain, "preconsent restart")
  state.candidate = NativeCandidate(schemaVersion: 1, channel: "stable", target: "macos-arm64", version: "9.0.0", buildNumber: "999", buildId: "9.0.0+999", sourceRevision: String(repeating: "b", count: 40), minimumSystemVersion: "13.0", publisherTeamId: "TESTTEAM12", archive: NativeArchive(url: "https://invalid.test", sha256: String(repeating: "a", count: 64), length: 5, edSignature: "test"))
  state.acceptedAt = 1; state.sourceBuild = "8.0.0+998"; state.sourceRevision = String(repeating: "a", count: 40); state.stage = "drained"
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: false) == .deferUnstarted, "precommit source restart is reversible")
  state.stage = "failed"; state.lastProvenStage = "draining"; state.handoffStarted = false
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: false) == .deferUnstarted, "a busy refusal while draining is not an unknown install")
  state.handoffStarted = true
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: false) == .unknown, "a started handoff stays uncertain")
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: false, installerAlive: true) == .unknown, "a live installer keeps the handoff uncertain")
  for stage in ["install_committed", "replacement_started", "relaunch_requested", "recovering", "unknown"] {
    state.stage = stage; state.replacementRequested = stage != "install_committed"
    try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: true, installerAlive: false) == .releaseUnreplaced, "the whole source bundle with no installer left proves no replacement (\(stage))")
    try check(NativeUpdateRecovery.decide(state: state, buildId: "9.0.0+999", revision: String(repeating: "b", count: 40), committedWorkload: false, installerAlive: false) == .unknown, "another bundle never releases an uncertain handoff (\(stage))")
  }
  state.targetStarted = true
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: true, installerAlive: false) == .unknown, "a started target is never released back to the source")
  state.targetStarted = false; state.replacementRequested = false; state.stage = "failed"
  state.handoffStarted = false; state.stage = "drained"; state.lastProvenStage = "drained"
  state.targetStarted = true
  try check(NativeUpdateRecovery.decide(state: state, buildId: state.sourceBuild!, revision: state.sourceRevision!, committedWorkload: true) == .unknown, "never automatically downgrade after target start")
  try check(NativeUpdateRecovery.decide(state: state, buildId: "9.0.0+999", revision: String(repeating: "b", count: 40), committedWorkload: false) == .unknown, "new version without matching work receipt is not success")
  try check(NativeUpdateRecovery.decide(state: state, buildId: "9.0.0+999", revision: String(repeating: "b", count: 40), committedWorkload: true) == .startTarget, "exact committed target can report readiness")
  let wrongPid: [String: Any] = ["pid": 99, "buildId": "9.0.0+999", "sourceRevision": String(repeating: "b", count: 40), "attemptId": "a", "installationId": identity]
  try check(!NativeUpdateReadiness.matches(candidate: state.candidate!, installedBuild: "9.0.0+999", installedRevision: String(repeating: "b", count: 40), payload: wrongPid, agentPid: 100, attempt: "a", installation: identity), "another runtime cannot claim readiness")
  // The agent died and the host lives on: every stage of an attempt has a way out.
  var live = NativeUpdateState()
  live.stage = "preparing"
  try check(NativeUpdateRecovery.afterAgentStop(state: live) == .prepareAgain, "a download of a dead agent is offered again")
  live.acceptedAt = 1
  for stage in ["consented", "draining", "drained"] {
    live.stage = stage
    try check(NativeUpdateRecovery.afterAgentStop(state: live) == .deferUnstarted, "a consent of a dead agent is asked again (\(stage))")
  }
  for stage in ["install_committed", "recovering"] {
    live.stage = stage; live.handoffStarted = true; live.replacementRequested = false
    try check(NativeUpdateRecovery.afterAgentStop(state: live) == .endHandoff, "a handoff nobody confirmed is ended (\(stage))")
    live.replacementRequested = true
    try check(NativeUpdateRecovery.afterAgentStop(state: live) == .unchanged, "a requested replacement is left alone (\(stage))")
  }
  live.replacementRequested = false; live.targetStarted = true
  try check(NativeUpdateRecovery.afterAgentStop(state: live) == .unchanged, "a started target proves itself")
  live.targetStarted = false; live.acceptedAt = nil
  for stage in ["idle", "offered", "prepared", "deferred", "cancelled", "failed", "recovering", "unknown"] {
    live.stage = stage
    try check(NativeUpdateRecovery.afterAgentStop(state: live) == .unchanged, "nothing in flight, nothing to settle (\(stage))")
  }
  state.nativeSuccess = true
  try check(NativeUpdateRecovery.decide(state: state, buildId: "8.0.0+998", revision: String(repeating: "a", count: 40), committedWorkload: true) == .unknown, "completed receipt cannot authorize an older app copy")
  var stale = NativeUpdateState()
  stale.candidate = state.candidate; stale.stage = "cancelled"
  let olderThanRunning: (NativeCandidate) -> Bool = { _ in false }
  let newerThanRunning: (NativeCandidate) -> Bool = { _ in true }
  try check(NativeUpdateRecovery.obsolete(state: stale, isNewer: olderThanRunning), "a cancelled offer for a version installed by hand is forgotten")
  try check(!NativeUpdateRecovery.obsolete(state: stale, isNewer: newerThanRunning), "a cancelled offer that is still newer is kept")
  stale.stage = "failed"; stale.handoffStarted = true
  try check(!NativeUpdateRecovery.obsolete(state: stale, isNewer: olderThanRunning), "a failure after the handoff is never forgotten")
  stale.handoffStarted = false; stale.stage = "draining"
  try check(!NativeUpdateRecovery.obsolete(state: stale, isNewer: olderThanRunning), "an attempt in flight is never forgotten")
  stale.stage = "ui_visible"; stale.nativeSuccess = true
  try check(!NativeUpdateRecovery.obsolete(state: stale, isNewer: olderThanRunning), "a completed update keeps its record")
  print("{\"ok\":true,\"checks\":\(checks),\"scope\":\"native-store-and-recovery\"}")
} catch {
  fputs("Native updater boundary probe failed.\n", stderr)
  exit(1)
}
