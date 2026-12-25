import Foundation

private let saved = "2027-01-15T10:00:00"
private let megabyte: Int64 = 1 << 20

/// Time goes only when somebody sleeps.
final class Clock {
  var now = start
  var slept: [TimeInterval] = []
  func sleep(_ seconds: TimeInterval) {
    now += seconds
    slept.append(seconds)
  }
}

extension Place {
  /// Three parts, most of them zeros that take no room on the disk.
  func cargo(_ size: Int64 = 33 * megabyte, _ mark: String = "x") throws -> Cargo {
    let url = file("cargo")
    try Data(mark.utf8).write(to: url)
    guard truncate(url.path, off_t(size)) == 0 else { throw Broken(description: "no large file") }
    return Cargo(file: url, content: try FileContent(of: url))
  }
  func courier(
    _ space: FakeSpace, _ clock: Clock, _ mirror: Mirror? = nil, patience: Int = Courier.patience
  ) throws -> Courier {
    let client = SpaceFolderClient(
      base: FakeServer.base, passes: try signedIn(), hostHash: host, transport: space)
    return Courier(
      client: client, outbox: try outbox(), mirror: try mirror ?? self.mirror(), patience: patience,
      clock: { clock.now }, sleep: { clock.sleep($0) })
  }
  /// As the system asks: always the same way until it has an answer.
  func ask(_ cargo: Cargo, in parent: String = "root", at clock: Clock) throws -> Outbox.Intent {
    try outbox().newFile(
      "t1", in: parent, named: "a.mp4", content: cargo.content, savedAt: saved, epoch: epoch, now: clock.now)
  }
}

private func isDone(_ end: Courier.End, line: Int = #line) throws -> SpaceChange {
  guard case .done(let change) = end else { throw Broken(description: "line \(line): \(end)") }
  return change
}
private func isLater(_ end: Courier.End) -> Bool {
  if case .later = end { return true }
  return false
}
private func isTold(_ end: Courier.End) -> Bool {
  if case .told = end { return true }
  return false
}

func courierTests() {
  test("whatever request or answer is lost, the file comes once") { place in
    let cargo = try place.cargo()
    let calm = FakeSpace()
    _ = try place.mirror([])
    _ = try isDone(try await place.courier(calm, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo))
    try same(calm.asked.count, 6, "/uploads, /uploads/parts, three parts, /uploads/complete")
    try place.outbox().close(Outbox.creation("t1"))
    for lost in 0..<calm.asked.count {
      for loss in [FakeSpace.Loss.request, .answer] {
        let space = FakeSpace()
        let clock = Clock()
        space.lose = { n, _ in n == lost ? loss : nil }
        let change = try isDone(try await place.courier(space, clock).send(place.ask(cargo, at: clock), cargo: cargo))
        try same(space.live().count, 1, "\(lost) \(loss)")
        try same(change.item?.id, space.live()[0]["id"] as? String)
        try same(space.live()[0]["contentV"] as? String, cargo.content.id)
        try same(space.uploads.count, 1, "one upload")
        try check(space.arrivals.count == 3 && space.arrivals.values.allSatisfy { $0 == 1 }, "\(space.arrivals)")
        try place.outbox().close(Outbox.creation("t1"))
      }
    }
  }
  test("a process killed at any moment goes on from there") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    for lost in 0..<6 {
      let space = FakeSpace()
      let clock = Clock()
      space.lose = { n, _ in n == lost ? .answer : nil }
      let end = try await place.courier(space, clock, patience: 0).send(place.ask(cargo, at: clock), cargo: cargo)
      try check(isLater(end), "\(lost) \(end)")
      clock.sleep(60)
      // Everything in the memory is gone, and the system asks the same.
      _ = try isDone(try await place.courier(space, clock).send(place.ask(cargo, at: clock), cargo: cargo))
      try same(space.live().count, 1)
      try check(space.arrivals.values.allSatisfy { $0 == 1 }, "\(lost) \(space.arrivals)")
      if lost > 1 { try same(space.count("/uploads/parts"), 1, "everything had come") }
      // It was killed again before the answer was written down.
      _ = try isDone(try await place.courier(space, clock).send(place.ask(cargo, at: clock), cargo: cargo))
      try same(space.live().count, 1, "sent twice")
      try place.outbox().close(Outbox.creation("t1"))
    }
  }
  test("a part that is on its way still comes when another one fails") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    space.slowness = 0.05
    space.lose = { _, asked in asked.path == "/u1/1" && space.puts <= 3 ? .request : nil }
    _ = try isDone(try await place.courier(space, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo))
    try same(space.puts, 4)
  }
  test("a part that has come gives the patience back") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    var fallen: [Int: Int] = [:]
    // At every attempt one part comes and the others are lost.
    space.lose = { _, asked in
      guard asked.request.httpMethod == "PUT" else { return nil }
      let attempt = space.asked.filter { $0.path == "/uploads" }.count
      fallen[attempt, default: 0] += 1
      return fallen[attempt] == 1 ? nil : .request
    }
    let courier = try place.courier(space, Clock(), patience: 1)
    _ = try isDone(try await courier.send(place.ask(cargo, at: Clock()), cargo: cargo))
    try same(space.count("/uploads"), 3)
  }
  test("refusals before a part that has come do not count") { place in
    let outbox = try place.outbox()
    let key = try place.ask(try place.cargo(1), at: Clock()).key
    for _ in 1..<Outbox.mostRefusals { _ = try outbox.failed(key, PartRefused(status: 403), now: start) }
    try outbox.goesOn(key)
    try same(try outbox.failed(key, PartRefused(status: 403), now: start), .again(start.addingTimeInterval(1)))
  }
  test("a call has only so much patience, and the next one waits for its time") { place in
    let cargo = try place.cargo(1)
    _ = try place.mirror([])
    let space = FakeSpace()
    let clock = Clock()
    space.lose = { _, _ in .request }
    let courier = try place.courier(space, clock)
    guard case .later(let date) = try await courier.send(place.ask(cargo, at: clock), cargo: cargo) else {
      throw Broken(description: "not later")
    }
    try same(clock.slept, [1, 2, 4, 8, 16])
    try same(date, clock.now.addingTimeInterval(32))
    try same(space.asked.count, 6)
    guard case .rests(date) = try await courier.send(place.ask(cargo, at: clock), cargo: cargo) else {
      throw Broken(description: "the server says nothing of it")
    }
    try same(space.asked.count, 6, "asked before its time")
    clock.sleep(32)
    space.lose = { _, _ in nil }
    _ = try isDone(try await courier.send(place.ask(cargo, at: clock), cargo: cargo))
  }
  test("not more than nine addresses and three parts at once") { place in
    let cargo = try place.cargo(10 * 16 * megabyte)
    _ = try place.mirror([])
    let space = FakeSpace()
    space.slowness = 0.2
    var behind: [Int64] = []
    let courier = try place.courier(space, Clock())
    _ = try isDone(
      try await courier.send(place.ask(cargo, at: Clock()), cargo: cargo) { behind.append($0) })
    let signed = space.asked.filter { $0.path == "/uploads/parts" }.map { ($0.body["parts"] as? [Fields])?.count }
    try same(signed, [9, 1])
    try same(space.mostAtOnce, 3)
    try same(behind, (0...10).map { Int64($0) * 16 * megabyte })
  }
  test("an upload the server has let go begins again once") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    for path in ["/uploads", "/uploads/parts", "/uploads/complete"] {
      let space = FakeSpace()
      space.instead = [path: [.refused(409, "UPLOAD_EXPIRED")]]
      let first = try place.ask(cargo, at: Clock())
      _ = try isDone(try await place.courier(space, Clock()).send(first, cargo: cargo))
      try same(space.live().count, 1, path)
      let ops = Set(space.asked.filter { $0.path == "/uploads" }.compactMap { $0.body["op"] as? String })
      try same(ops.count, 2, "a new op")
      try place.outbox().close(first.key)

      let deaf = FakeSpace()
      deaf.instead = [path: [.refused(409, "UPLOAD_EXPIRED"), .refused(404, "UPLOAD_GONE")]]
      try check(isTold(try await place.courier(deaf, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo)))
      try same(deaf.live().count, 0)
    }
  }
  test("a damaged part is sent again with all the others") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    space.isSpoiled = true
    _ = try isDone(try await place.courier(space, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo))
    try same(space.puts, 6)
    try same(space.live()[0]["contentV"] as? String, cargo.content.id)
  }
  test("a file whose folder is gone lies in the nearest one that is alive") { place in
    let cargo = try place.cargo()
    let rows = [row("a", "folder"), row("b", in: "a", "folder"), row("c", in: "b", "folder")]
    let mirror = try place.mirror(rows)
    let space = FakeSpace(rows)
    space.erase("b")
    let clock = Clock()
    let first = try place.ask(cargo, in: "c", at: clock)
    let courier = try place.courier(space, clock, mirror)
    let change = try isDone(try await courier.send(first, cargo: cargo))
    try same(space.live()[0]["parentId"] as? String, "a")
    // The system still asks for the old folder: it must not be a second file.
    let again = try isDone(try await courier.send(place.ask(cargo, in: "c", at: clock), cargo: cargo))
    try same(again.item?.id, change.item?.id)
    try same(space.live().count, 1)
  }
  test("when the folder goes at the last moment no part is sent again") { place in
    let cargo = try place.cargo()
    let rows = [row("a", "folder"), row("b", in: "a", "folder")]
    let mirror = try place.mirror(rows)
    let space = FakeSpace(rows)
    space.lose = { _, asked in
      if asked.path == "/uploads/parts" { space.erase("b") }
      return nil
    }
    let courier = try place.courier(space, Clock(), mirror)
    _ = try isDone(try await courier.send(place.ask(cargo, in: "b", at: Clock()), cargo: cargo))
    try same(space.live()[0]["parentId"] as? String, "a")
    try same([space.puts, space.uploads.count], [3, 1])
  }
  test("a folder that dies again and again does not go round for ever") { place in
    let rows = [row("a", "folder")]
    let mirror = try place.mirror(rows)
    let space = FakeSpace(rows)
    // The journal says that it is alive, and the server that it is not.
    space.instead = ["/folders": Array(repeating: .refused(404, "PARENT_GONE"), count: 50)]
    let intent = try place.outbox().newFolder("t", in: "a", named: "n", epoch: epoch, now: start)
    guard case .closed(.findParent, _) = try await place.courier(space, Clock(), mirror).send(intent) else {
      throw Broken(description: "not closed")
    }
    try same(space.count("/folders"), Courier.mostMoves + 1)
    let parents = space.asked.filter { $0.path == "/folders" }.map { $0.body["parent"] as? String }
    try same(parents, ["a", "root", "root", "root"], "a folder the server has called gone is not the answer")
  }
  test("a file that changes while it is being sent is not put together") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let handle = try FileHandle(forWritingTo: cargo.file)
    try handle.seek(toOffset: UInt64(20 * megabyte))
    try handle.write(contentsOf: Data("later".utf8))
    try handle.close()
    let space = FakeSpace()
    let error = try await failure {
      _ = try await place.courier(space, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo)
    }
    try same(error as? ContentId.Failure, .fileChanged)
    try check(space.arrivals["/u1/2"] == nil && space.count("/uploads/complete") == 0)
  }
  test("a plan with parts of another size is not followed") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    space.instead = ["/uploads": [.ok(["id": "u9", "partSize": 5 << 20, "partCount": 7, "have": [Int]()])]]
    _ = try isDone(try await place.courier(space, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo))
    try same(space.count("/uploads"), 2)
    try check(!space.asked.contains { $0.body["id"] as? String == "u9" })
  }
  test("a cancelled call lets nothing go") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    space.slowness = 30
    let intent = try place.ask(cargo, at: Clock())
    let courier = try place.courier(space, Clock())
    let call = Task { try await courier.send(intent, cargo: cargo) }
    while space.puts == 0 { try await Task.sleep(nanoseconds: 5_000_000) }
    call.cancel()
    let error = try await failure { _ = try await call.value }
    try check(error is CancellationError, "\(error)")
    try same(try place.outbox().intent(intent.key), intent, "neither refused nor put off")
    try await courier.letGo()
    try same(space.count("/uploads/abort"), 0)
    space.slowness = 0
    _ = try isDone(try await courier.send(intent, cargo: cargo))
    try same(space.uploads.count, 1)
  }
  test("an upload nobody wants any more is let go") { place in
    let cargo = try place.cargo()
    _ = try place.mirror([])
    let space = FakeSpace()
    space.lose = { _, asked in asked.path == "/uploads/complete" ? .request : nil }
    let courier = try place.courier(space, Clock(), patience: 0)
    _ = try await courier.send(place.ask(cargo, at: Clock()), cargo: cargo)
    // The file was saved again: the old content is not to come.
    let next = try place.cargo(1, "y")
    _ = try place.ask(next, at: Clock())
    space.lose = { _, _ in .request }
    _ = try await failure { try await courier.letGo() }
    space.lose = { _, _ in nil }
    try await courier.letGo()
    try check(space.uploads["u1"]?.isOver == true, "the server has not heard it")
    try await courier.letGo()
    try same(space.count("/uploads/abort"), 2, "heard once is enough")

    // What the server has forgotten by itself is not asked about for ever.
    try place.outbox().opened("u7", by: "nobody")
    try await courier.letGo()
    try await courier.letGo()
    try same(space.count("/uploads/abort"), 3)
  }
  test("what was let go before the connection went is room all the same") { place in
    _ = try place.mirror([])
    let space = FakeSpace()
    let courier = try place.courier(space, Clock(), patience: 0)
    for n in 1...3 { try place.outbox().opened("u\(n)", by: "nobody\(n)") }
    space.lose = { _, _ in space.count("/uploads/abort") > 1 ? .request : nil }
    try check(try await courier.letGo())
    try same(try place.outbox().abandoned(), ["u2", "u3"])
    space.lose = { _, _ in nil }
    try check(try await courier.letGo())
    try check(try await !courier.letGo(), "there is nothing more")
  }
  test("room is made once, however much of it there seems to be") { place in
    let cargo = try place.cargo(1)
    _ = try place.mirror([])
    let space = FakeSpace()
    space.room = 0
    var asked = 0
    let end = try await place.courier(space, Clock()).send(place.ask(cargo, at: Clock()), cargo: cargo, room: {
      asked += 1
      return asked < 5
    })
    try check(isTold(end), "\(end)")
    try same(asked, 1)
    try same(space.count("/uploads"), 2)
  }
  test("an intent of another history of the space gets another op") { place in
    let outbox = try place.outbox()
    let old = try outbox.newFolder("t", in: "root", named: "n", epoch: epoch, now: start)
    let new = try outbox.newFolder("t", in: "root", named: "n", epoch: otherEpoch, now: start)
    try check(old.op != new.op)
    try same(new.epoch, otherEpoch)
  }
  test("a wish older than the memory of the server is looked at first") { place in
    let mirror = try place.mirror([row("a", metaV: 1)])
    let space = FakeSpace([row("a", metaV: 1)])
    space.change("a", ["name": "theirs", "metaV": 2])
    let clock = Clock()
    let item = try mirror.item("a")!
    let intent = try place.outbox().change(item, name: "mine", parent: nil, epoch: epoch, now: start)!
    clock.sleep(Outbox.memory)
    guard case .closed(.takeItem, _) = try await place.courier(space, clock, mirror).send(intent) else {
      throw Broken(description: "the old name was sent")
    }
    try same(space.name("a"), "theirs")
    try same(space.count("/items/update"), 0)
  }
  test("the gate lets two in and does not lose a place") { _ in
    let gate = Gate(2)
    final class Tally {
      var inside = 0
      var most = 0
      let lock = NSLock()
    }
    let tally = Tally()
    try await withThrowingTaskGroup(of: Void.self) { group in
      for n in 0..<8 {
        group.addTask {
          let one = Task {
            try await gate.pass {
              tally.lock.withLock {
                tally.inside += 1
                tally.most = max(tally.most, tally.inside)
              }
              try await Task.sleep(nanoseconds: 20_000_000)
              tally.lock.withLock { tally.inside -= 1 }
            }
          }
          // Some of those who wait leave.
          if n > 1, n % 2 == 0 { one.cancel() }
          _ = await one.result
        }
      }
      try await group.waitForAll()
    }
    try same(tally.most, 2)
    var passed = 0
    for _ in 0..<3 { try await gate.pass { passed += 1 } }
    try same(passed, 3)
  }
  test("what the server refuses comes back the way it went") { _ in
    try same(Removal.trash.comesBack, .oldItem, "an error leaves the file in the trash for ever")
    try same(Removal.erase.comesBack, .rejection, "after rm nothing else brings it back")
  }
}
