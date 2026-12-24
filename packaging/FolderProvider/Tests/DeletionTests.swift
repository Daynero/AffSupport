import Foundation

private struct Thresholds: Decodable {
  struct Ask: Decodable { let files: Int, all: Int, asks: Bool }
  let asks: [Ask]
}

private let later = start.addingTimeInterval(Deletions.quiet)
/// The folder `old` with ten files, and twenty files beside it.
private let thirty = [row("old", "folder")] + files(10, in: "old", prefix: "old") + files(20)
private let oldIds = (0..<10).map { "old\($0)" } + ["old"]

private func vanished(_ ids: [String], seen: Int = 10) -> [Vanished] {
  ids.map { Vanished(id: $0, seen: seen, baseContentV: $0 == "old" ? nil : "v1") }
}
private func only(_ stages: [String: Deletions.Stage]) throws -> (id: String, stage: Deletions.Stage) {
  guard stages.count == 1, let one = stages.first else { throw Broken(description: "\(stages.count) groups") }
  return (one.key, one.value)
}
private func hear(_ mirror: Mirror, _ items: [Fields], seq: Int) throws {
  let cursor = try mirror.cursor ?? 0
  try same(try mirror.apply(epoch: epoch, prev: cursor, seq: seq, items: rows(items)), .applied)
}
private func sent(_ stage: Deletions.Stage) -> TrashRequest? {
  if case .send(let request) = stage { return request }
  return nil
}

func deletionTests() {
  // The space must not decide for the person: a colleague adds a file or removes one, and the group that was a
  // third of the space no longer is.
  test("bulk 1: the question stands when a colleague adds a file") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    try same(try only(deletions.stages(now: later)).stage, .ask(files: 10))
    try hear(mirror, [row("new", seq: 11)], seq: 11)
    try same(try mirror.fileCount(), 31)
    try same(try only(deletions.stages(now: later)).stage, .ask(files: 10))
  }
  test("bulk 2: after a colleague's file «put back» still puts all of it back") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.stages(now: later)).id
    try hear(mirror, [row("new", seq: 11)], seq: 11)
    try same(try deletions.answer(.putBack, to: id, shown: 10, now: later), .putBack(oldIds))
    try same(try only(place.deletions(mirror).stages(now: later)).stage, .putBack(oldIds), "after a restart")
    try deletions.finish(id)
    try same(try deletions.stages(now: later).count, 0)
  }
  test("bulk 3: the question is there again after a restart") { place in
    let mirror = try place.mirror(thirty)
    try place.deletions(mirror).add(vanished(oldIds), now: start)
    let unasked = try Place()
    try FileManager.default.copyItem(at: place.file("deletions"), to: unasked.file("deletions"))
    let other = try unasked.mirror(thirty)
    _ = try place.deletions(mirror).stages(now: later)
    for (place, mirror) in [(place, mirror), (unasked, other)] {
      try hear(mirror, [row("new", seq: 11)], seq: 11)
      try same(try only(place.deletions(place.mirror()).stages(now: later)).stage, .ask(files: 10))
    }
  }
  test("bulk 4: the question is about those that are left") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.stages(now: later)
    let three = (0..<3).map { row("old\($0)", in: "old", seq: 11 + $0, state: "trashed") }
    try hear(mirror, three, seq: 13)
    let group = try only(deletions.stages(now: later))
    try same(group.stage, .ask(files: 7))
    let request = sent(try deletions.answer(.delete, to: group.id, shown: 7, now: later))
    try same(request?.confirmed, 7)
  }
  test("bulk 5: a program killed in the middle of an answer deletes nothing") { _ in
    for answer in [Deletions.Answer.putBack, .delete] {
      let place = try Place()
      let mirror = try place.mirror(thirty)
      let deletions = try place.deletions(mirror)
      try deletions.add(vanished(oldIds), now: start)
      let id = try only(deletions.stages(now: later)).id
      try hear(mirror, [row("new", seq: 11)], seq: 11)
      let file = place.file("deletions").appendingPathComponent("\(id).group")
      let asked = try Data(contentsOf: file).count
      _ = try deletions.answer(answer, to: id, shown: 10, now: later)
      let whole = try Data(contentsOf: file)
      try check(whole.count > asked)
      for length in asked..<whole.count {
        try whole.prefix(length).write(to: file)
        let stage = try only(place.deletions(mirror).stages(now: later)).stage
        try same(stage, length == asked ? .ask(files: 10) : .unreadable, "cut at \(length)")
      }
      try whole.write(to: file)
      let stage = try only(place.deletions(mirror).stages(now: later)).stage
      try same(sent(stage)?.confirmed, answer == .delete ? 10 : nil)
      if answer == .putBack { try same(stage, .putBack(oldIds)) }
    }
  }
  test("a colleague's file in the deleted folder is asked about") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.stages(now: later)).id
    try hear(mirror, [row("theirs", in: "old", seq: 11)], seq: 11)
    try same(try deletions.answer(.delete, to: id, shown: 10, now: later), .ask(files: 11), "the number was another")
    try same(try only(place.deletions(mirror).stages(now: later)).stage, .ask(files: 11), "nothing was decided")
    let request = sent(try deletions.answer(.delete, to: id, shown: 11, now: later))
    try same(request?.confirmed, 11)
    try same(request?.items, [.init(id: "old", seen: 10, baseContentV: nil)], "the server sees what was not seen")
  }
  test("the server's count is asked about and sent back, and there is no third question") { place in
    let mirror = try place.mirror(thirty)
    let (deletions, outbox) = (try place.deletions(mirror), try place.outbox())
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.stages(now: later)).id
    guard let first = sent(try deletions.answer(.delete, to: id, shown: 10, now: later)) else {
      throw Broken(description: "not sent")
    }
    try same(first.confirmed, 10)
    let one = try outbox.trash(first, now: later)
    let body = try JSONSerialization.data(withJSONObject: ["error": "CONFIRM_MANY", "files": 12] as Fields)
    let many = Refusal(status: 409, code: "CONFIRM_MANY", body: body)
    try same(try outbox.failed(one.key, many, now: later), .closed, "nothing is repeated without an answer")
    try deletions.serverAsks(id, many)
    try same(try only(place.deletions(mirror).stages(now: later)).stage, .ask(files: 12))
    try same(try deletions.answer(.delete, to: id, shown: 10, now: later), .ask(files: 12))
    guard let second = sent(try deletions.answer(.delete, to: id, shown: 12, now: later)) else {
      throw Broken(description: "a third question")
    }
    try same(second.confirmed, 12)
    let two = try outbox.trash(second, now: later)
    try check(two.op != one.op)
    try same(fields(two.body)["confirmed"] as? Int, 12)
    try same(sent(try only(place.deletions(mirror).stages(now: later)).stage), second)
  }
  test("a small group the server finds large becomes a question") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(["f1"]), now: start)
    let group = try only(deletions.stages(now: later))
    try check(sent(group.stage) != nil)
    try deletions.serverAsks(group.id, Refusal(status: 409, code: "CONFIRM_MANY", body: Data(#"{"files":60}"#.utf8)))
    try same(try only(deletions.stages(now: later)).stage, .ask(files: 60))
    try hear(mirror, [row("f1", seq: 11, state: "trashed")], seq: 11)
    try same(try only(deletions.stages(now: later)).stage, .putBack(["f1"]), "nothing is left to ask about")
  }
  test("the thresholds are those of the examples") { _ in
    for ask in try examples("deletions", as: Thresholds.self).asks {
      try same(Deletions.isMany(ask.files, of: ask.all), ask.asks, "\(ask.files) of \(ask.all)")
    }
  }
  test("a small group is sent by itself once it is quiet") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    try deletions.add(vanished(["f1"]), now: start)
    let almost = start.addingTimeInterval(Deletions.quiet - 0.1)
    try same(try only(deletions.stages(now: almost)).stage, .wait)
    try deletions.add(vanished(["f2"], seen: 9), now: almost)
    try same(try only(deletions.stages(now: later)).stage, .wait, "one more has come")
    let request = sent(try only(deletions.stages(now: almost.addingTimeInterval(Deletions.quiet))).stage)
    try same(
      request?.items,
      [.init(id: "f1", seen: 10, baseContentV: "v1"), .init(id: "f2", seen: 9, baseContentV: "v1")])
    try check(request?.confirmed == nil, "nobody was asked")
    try deletions.add(vanished(["f3"]), now: later)
    try same(try deletions.stages(now: later).count, 2, "a group that has gone out does not grow")
  }
  test("one action stays one group when the system pauses in the middle of it") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    var now = start
    for file in 0..<12 {
      now.addTimeInterval(file == 6 ? 2.5 : 0.1)
      for (_, stage) in try deletions.stages(now: now) { try same(stage, .wait, "before file \(file)") }
      try deletions.add(vanished(["f\(file)"]), now: now)
    }
    try same(try only(deletions.stages(now: now.addingTimeInterval(Deletions.quiet))).stage, .ask(files: 12))
  }
  test("a clock that was set back does not hold a group for ever") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    try deletions.add(vanished(["f1"]), now: start)
    try check(sent(try only(deletions.stages(now: start.addingTimeInterval(-day))).stage) != nil)
  }
  test("the same deletion asked for again is not a new one") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(["f1"]), now: start)
    let request = sent(try only(deletions.stages(now: later)).stage)
    try place.deletions(mirror).add(vanished(["f1"]), now: later)
    try same(sent(try only(deletions.stages(now: later)).stage), request)
  }
  test("what vanishes while the question stands joins it") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.stages(now: later)
    let hour = start.addingTimeInterval(3600)
    try deletions.add(vanished(["f1"]), now: hour)
    try same(try only(deletions.stages(now: hour)).stage, .ask(files: 11))
  }
  test("a group that cannot be read deletes nothing") { place in
    let mirror = try place.mirror(thirty)
    _ = try place.deletions(mirror)
    let opened = #"{"opened":{"all":30,"epoch":"\#(epoch)","version":1}}"# + "\n"
    let one = #"{"vanished":{"at":1,"id":"f1","seen":10}}"# + "\n"
    let answered = #"{"answered":{"_0":"delete","entries":1}}"# + "\n"
    let file = place.file("deletions").appendingPathComponent("g.group")
    func stage(_ text: String) throws -> Deletions.Stage {
      try Data(text.utf8).write(to: file)
      return try only(place.deletions(mirror).stages(now: later)).stage
    }
    try check(sent(try stage(opened + one + answered)) != nil, "a whole one is read")
    let broken = [
      "", one + answered, opened + "\n" + one + answered, opened + answered, opened + one + one + answered,
      opened + #"{"future":{}}"# + "\n" + one + answered, opened + opened + one + answered,
      opened.replacingOccurrences(of: #""version":1"#, with: #""version":2"#) + one + answered,
      opened + one + answered.dropLast()
    ]
    for text in broken { try same(try stage(text), .unreadable, text) }
  }
  test("a deletion is on the disk before the system hears that it was taken") { place in
    let mirror = try place.mirror(thirty)
    var works = false
    var flushes = 0
    let deletions = try place.deletions(mirror) { _ in
      flushes += 1
      return works
    }
    _ = try await failure { try deletions.add(vanished(["f1"]), now: start) }
    try same(try place.deletions(mirror).stages(now: later).count, 0)
    works = true
    flushes = 0
    try deletions.add(vanished(["f1"]), now: start)
    try check(flushes > 0)
    try same(try only(place.deletions(mirror).stages(now: start)).stage, .wait)
    works = false
    _ = try await failure { _ = try deletions.stages(now: later) }
    try same(try only(place.deletions(mirror).stages(now: start)).stage, .wait, "nothing goes out unwritten")
  }
  test("nobody is asked about what they may not delete") { place in
    let deletions = try place.deletions(place.mirror(thirty, mayDelete: false))
    try deletions.add(vanished(oldIds), now: start)
    try same(try only(deletions.stages(now: later)).stage, .putBack(oldIds))
  }
  test("a group of another history of the space is put back") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.stages(now: later)).id
    _ = try deletions.answer(.delete, to: id, shown: 10, now: later)
    try mirror.startOver()
    try same(try only(deletions.stages(now: later)).stage, .wait, "there is no list to count with")
    let page: ListPage = try decode(listPage(thirty, cursor: 3, epoch: otherEpoch))
    try mirror.replace(with: page.items, from: page)
    try same(try only(deletions.stages(now: later)).stage, .putBack(oldIds))
  }
  test("a folder that is removed takes the question with it") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.stages(now: later)
    try deletions.folderLeaves()
    try same(try place.deletions(mirror).stages(now: later).count, 0)
    try same(try mirror.fileCount(), 30)
  }
  test("the extension writes a deletion down and the app asks about it") { place in
    let mirror = try place.mirror(thirty)
    let (writes, asks) = (try place.deletions(mirror), try place.deletions(mirror))
    try same(try asks.stages(now: start).count, 0)
    try writes.add(vanished(oldIds), now: start)
    let group = try only(asks.stages(now: later))
    try same(group.stage, .ask(files: 10))
    _ = try asks.answer(.putBack, to: group.id, shown: 10, now: later)
    try same(try only(writes.stages(now: later)).stage, .putBack(oldIds))
  }
}
