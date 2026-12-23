import Darwin
import Foundation

// Does answering the agent keep memory, and does the bridge outlive a failed accept? The agent
// asks this socket up to twice a second for as long as Soty runs, so anything a request leaves
// behind is gigabytes within days. Compiled with the shipped Bridge.swift and Models.swift by
// tests/native-update-bridge-memory.test.ts. Prints what one answered request leaves behind.
let path = CommandLine.arguments[1]
let warmUp = 300
let measured = 1500
let token = "bridge-memory-probe"
var kept: [UnsafeMutableRawPointer] = []

func fail(_ reason: String) -> Never {
  print(reason)
  exit(1)
}

func heap() -> (blocks: Int, bytes: Int) {
  var statistics = malloc_statistics_t()
  malloc_zone_statistics(nil, &statistics)
  return (Int(statistics.blocks_in_use), statistics.size_in_use)
}

func openSocket() -> Int32 {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  var timeout = timeval(tv_sec: 10, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
  return fd
}

func connectSocket(_ fd: Int32) -> Bool {
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8) + [0]) }
  return withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  } == 0
}

/// One connection and one new nonce per request, like the agent's own client. Plain POSIX in a
/// pool of its own, so that nothing the client does can be mistaken for growth of the server.
func answered() -> Bool {
  autoreleasepool {
    let fd = openSocket()
    guard fd >= 0 else { return false }
    defer { Darwin.close(fd) }
    let frame = Array(
      (#"{"schemaVersion":1,"nonce":"\#(UUID().uuidString)","token":"\#(token)","#
        + #""action":"pending","payload":{}}"# + "\n").utf8)
    guard connectSocket(fd), Darwin.send(fd, frame, frame.count, 0) == frame.count else {
      return false
    }
    var reply = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = Darwin.recv(fd, &buffer, buffer.count, 0)
      if count <= 0 { break }
      reply.append(contentsOf: buffer.prefix(count))
    }
    // An «error» is also an answer, and would measure nothing of the state's projection.
    return reply.last == 10 && reply.range(of: Data(#""value":"#.utf8)) != nil
  }
}

/// Lets accept fail once, as it does when the process has no free descriptor left.
func failOneAccept() {
  var limit = rlimit()
  getrlimit(RLIMIT_NOFILE, &limit)
  limit.rlim_cur = 64
  setrlimit(RLIMIT_NOFILE, &limit)
  let client = openSocket()
  var taken: [Int32] = []
  while case let fd = dup(client), fd >= 0 { taken.append(fd) }
  guard errno == EMFILE, connectSocket(client) else { fail("NO_DESCRIPTOR_PRESSURE") }
  // The kernel drops the client it could not hand over: the failure has really happened.
  var byte: UInt8 = 0
  guard Darwin.recv(client, &byte, 1, 0) == 0 else { fail("ACCEPT_DID_NOT_FAIL") }
  taken.forEach { Darwin.close($0) }
  Darwin.close(client)
}

let state = NativeUpdateState()
let bridge = try NativeUpdateSocket(path: path, token: token) { _ in
  // The shape of Coordinator's answer to «pending», the request that repeats.
  [
    "installerReady": state.installerReady, "handoffStarted": state.handoffStarted,
    "checkRequested": false, "state": try state.projection(),
  ]
}

Thread.detachNewThread {
  func run(_ requests: Int) {
    for _ in 0..<requests where !answered() { fail("NO_ANSWER") }
  }
  run(warmUp)
  let before = heap()
  run(measured)
  let after = heap()
  // Proof that the reading sees growth at all, in blocks the size of the leaked ones. Kept in a
  // global: the optimiser drops an allocation nobody reads.
  kept = (0..<256).map { _ in malloc(4096)! }
  guard heap().bytes - after.bytes >= 256 * 4096 else { fail("HEAP_READING_IS_BLIND") }
  kept.forEach { free($0) }
  failOneAccept()
  let survived = answered()
  let blocks = Double(after.blocks - before.blocks) / Double(measured)
  let bytes = Double(after.bytes - before.bytes) / Double(measured)
  print(
    "{\"blocksPerRequest\":\(blocks),\"bytesPerRequest\":\(bytes),"
      + "\"answersAfterFailedAccept\":\(survived)}")
  exit(0)
}
// The bridge answers on the main run loop; the launcher's own never ends either.
withExtendedLifetime(bridge) { CFRunLoopRun() }
