import Darwin
import Foundation

// Does answering the agent keep memory? The agent asks this socket twice a second for as long
// as Soty runs, so anything a request leaves behind is gigabytes within days. Compiled with the
// shipped Bridge.swift and Models.swift by tests/native-update-bridge-memory.test.ts.
// Prints the heap blocks and bytes left behind per answered request.
let path = CommandLine.arguments[1]
let warmUp = 300
let measured = 1500
let token = "bridge-memory-probe"

func heap() -> (blocks: Int, bytes: Int) {
  var statistics = malloc_statistics_t()
  malloc_zone_statistics(nil, &statistics)
  return (Int(statistics.blocks_in_use), statistics.size_in_use)
}

/// Plain POSIX, one connection per request like the agent's own client, so that nothing the
/// client does can be mistaken for growth of the server.
func ask(_ frame: [UInt8], _ reply: inout [UInt8]) -> Bool {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { return false }
  defer { Darwin.close(fd) }
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8) + [0]) }
  let connected = withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard connected == 0, Darwin.send(fd, frame, frame.count, 0) == frame.count else { return false }
  var ended = false
  while true {
    let count = Darwin.recv(fd, &reply, reply.count, 0)
    if count <= 0 { return ended }
    ended = reply[count - 1] == 10
  }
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
  let frame = Array(
    (#"{"schemaVersion":1,"nonce":"10000000-0000-4000-8000-000000000001","token":"\#(token)","#
      + #""action":"pending","payload":{}}"# + "\n").utf8)
  var reply = [UInt8](repeating: 0, count: 65_536)
  func run(_ requests: Int) {
    for _ in 0..<requests where !autoreleasepool(invoking: { ask(frame, &reply) }) {
      print("NO_ANSWER")
      exit(1)
    }
  }
  run(warmUp)
  let before = heap()
  run(measured)
  let after = heap()
  let blocks = Double(after.blocks - before.blocks) / Double(measured)
  let bytes = Double(after.bytes - before.bytes) / Double(measured)
  print("{\"requests\":\(measured),\"blocksPerRequest\":\(blocks),\"bytesPerRequest\":\(bytes)}")
  exit(0)
}
// The bridge answers on the main run loop; the launcher's own never ends either.
withExtendedLifetime(bridge) { CFRunLoopRun() }
