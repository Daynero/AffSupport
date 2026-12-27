import Darwin
import Foundation

// Compiled with ../../AgentRestart.swift by tests/agent-crash-restart.test.ts.

func check(_ condition: Bool, _ name: String) {
  if condition { return }
  fputs("FAILED \(name)\n", stderr)
  exit(1)
}
typealias Failure = AgentRestartPolicy.Failure
func pauses(
  _ policy: inout AgentRestartPolicy, _ count: Int, _ failure: Failure = .stopped,
  at now: TimeInterval = 0, unattended: Bool = false
) -> [TimeInterval?] {
  (0..<count).map { _ in policy.pause(after: failure, at: now, unattended: unattended) }
}

var worked = AgentRestartPolicy()
worked.becameReady(at: 0)
check(pauses(&worked, 7) == [1, 5, 30, 120, 300, 300, 300], "pauses grow and never end")

var steady = AgentRestartPolicy()
steady.becameReady(at: 0)
_ = pauses(&steady, 3, at: 1)
steady.becameReady(at: 100)
check(pauses(&steady, 1, at: 699) == [120], "a short life keeps the count")
steady.becameReady(at: 1000)
check(pauses(&steady, 2, at: 1600) == [1, 5], "ten steady minutes start over")
check(pauses(&steady, 1, at: 9000) == [30], "time spent stopped is not steady work")

var broken = AgentRestartPolicy()
check(pauses(&broken, 4) == [1, 5, 30, nil], "a Soty that never came up says so")
var atSignIn = AgentRestartPolicy()
check(
  pauses(&atSignIn, 5, unattended: true) == [1, 5, 30, 120, 300], "nobody to tell at sign-in")

var files = AgentRestartPolicy()
check(pauses(&files, 1, .filesMissing) == [nil], "a broken install is said at once")
files.becameReady(at: 0)
check(pauses(&files, 4, .filesMissing) == [1, 5, 30, nil], "files replaced by an update return")

var slow = AgentRestartPolicy()
check(pauses(&slow, 1, .notReady) == [nil], "never ready, somebody is waiting")
check(pauses(&slow, 1, .notReady, unattended: true) == [1], "never ready at sign-in")
slow.becameReady(at: 0)
check(pauses(&slow, 1, .notReady) == [5], "was ready before")

// A real kill -9: the leader goes, its children stay, and only the sweep ends them. None of
// them is suspended: the kernel hangs up a group left with a stopped member, and the count
// below would then depend on who is first.
func members(_ group: pid_t) -> [pid_t] {
  var found = [pid_t](repeating: 0, count: 64)
  let count = proc_listpgrppids(group, &found, Int32(found.count * MemoryLayout<pid_t>.size))
  return found.prefix(Int(max(0, count))).filter { $0 > 0 }
}
let agent = Process()
agent.executableURL = URL(fileURLWithPath: "/bin/sh")
agent.arguments = ["-c", "sleep 60 & sleep 60 & wait"]
let ended = DispatchSemaphore(value: 0)
agent.terminationHandler = { _ in ended.signal() }
try agent.run()
let pid = agent.processIdentifier
usleep(500_000)
let group = AgentProcessGroup(leader: pid)
check(group != nil, "the agent leads its own group")
check(AgentProcessGroup(leader: getpid()) == nil, "never the host's own group")
kill(pid, SIGKILL)
ended.wait()
check(members(pid).count == 2, "a killed agent leaves its children running")
group?.stopLeftovers()
usleep(300_000)
check(members(pid).isEmpty, "the sweep ends them")
group?.stopLeftovers()
print("ok")
