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
private func only(_ stages: [(group: String, stage: Deletions.Stage)]) throws -> (id: String, stage: Deletions.Stage) {
  guard stages.count == 1, let one = stages.first else { throw Broken(description: "\(stages.count) groups") }
  return (one.group, one.stage)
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
    try same(try only(deletions.decide(now: later)).stage, .ask(files: 10))
    try hear(mirror, [row("new", seq: 11)], seq: 11)
    try same(try mirror.fileCount(), 31)
    try same(try only(deletions.decide(now: later)).stage, .ask(files: 10))
  }
  test("bulk 2: after a colleague's file «put back» still puts all of it back") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.decide(now: later)).id
    try hear(mirror, [row("new", seq: 11)], seq: 11)
    try same(try deletions.answer(.putBack, to: id, shown: 10, now: later), .putBack(oldIds))
    try same(try only(place.deletions(mirror).decide(now: later)).stage, .putBack(oldIds), "after a restart")
    try deletions.finish(id, now: later)
    try same(try deletions.decide(now: later).count, 0)
  }
  test("bulk 3: the question is there again after a restart") { place in
    let mirror = try place.mirror(thirty)
    try place.deletions(mirror).add(vanished(oldIds), now: start)
    let unasked = try Place()
    try FileManager.default.copyItem(at: place.file("deletions"), to: unasked.file("deletions"))
    let other = try unasked.mirror(thirty)
    _ = try place.deletions(mirror).decide(now: later)
    for (place, mirror) in [(place, mirror), (unasked, other)] {
      try hear(mirror, [row("new", seq: 11)], seq: 11)
      try same(try only(place.deletions(place.mirror()).decide(now: later)).stage, .ask(files: 10))
    }
  }
  test("bulk 4: the question is about those that are left") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.decide(now: later)
    let three = (0..<3).map { row("old\($0)", in: "old", seq: 11 + $0, state: "trashed") }
    try hear(mirror, three, seq: 13)
    let group = try only(deletions.decide(now: later))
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
      let id = try only(deletions.decide(now: later)).id
      try hear(mirror, [row("new", seq: 11)], seq: 11)
      let file = place.file("deletions").appendingPathComponent("\(id).group")
      let asked = try Data(contentsOf: file).count
      _ = try deletions.answer(answer, to: id, shown: 10, now: later)
      let whole = try Data(contentsOf: file)
      try check(whole.count > asked)
      for length in asked..<whole.count {
        try whole.prefix(length).write(to: file)
        let stage = try only(place.deletions(mirror).decide(now: later)).stage
        try same(stage, length == asked ? .ask(files: 10) : .unreadable, "cut at \(length)")
      }
      try whole.write(to: file)
      let stage = try only(place.deletions(mirror).decide(now: later)).stage
      try same(sent(stage)?.confirmed, answer == .delete ? 10 : nil)
      if answer == .putBack { try same(stage, .putBack(oldIds)) }
    }
  }
  test("a colleague's file in the deleted folder is asked about") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.decide(now: later)).id
    try hear(mirror, [row("theirs", in: "old", seq: 11)], seq: 11)
    try same(try deletions.answer(.delete, to: id, shown: 10, now: later), .ask(files: 11), "the number was another")
    try same(try only(place.deletions(mirror).decide(now: later)).stage, .ask(files: 11), "nothing was decided")
    let request = sent(try deletions.answer(.delete, to: id, shown: 11, now: later))
    try same(request?.confirmed, 11)
    try same(request?.items, [.init(id: "old", seen: 10, baseContentV: nil)], "the server sees what was not seen")
  }
  test("the server's count is asked about and sent back, and there is no third question") { place in
    let mirror = try place.mirror(thirty)
    let (deletions, outbox) = (try place.deletions(mirror), try place.outbox())
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.decide(now: later)).id
    guard let first = sent(try deletions.answer(.delete, to: id, shown: 10, now: later)) else {
      throw Broken(description: "not sent")
    }
    try same(first.confirmed, 10)
    let one = try outbox.trash(first, now: later)
    let body = try JSONSerialization.data(withJSONObject: ["error": "CONFIRM_MANY", "files": 12] as Fields)
    let many = Refusal(status: 409, code: "CONFIRM_MANY", body: body)
    try same(try outbox.failed(one.key, many, now: later), .closed, "nothing is repeated without an answer")
    try deletions.serverAsks(id, many, now: later)
    try same(try only(place.deletions(mirror).decide(now: later)).stage, .ask(files: 12))
    try same(try deletions.answer(.delete, to: id, shown: 10, now: later), .ask(files: 12))
    guard let second = sent(try deletions.answer(.delete, to: id, shown: 12, now: later)) else {
      throw Broken(description: "a third question")
    }
    try same(second.confirmed, 12)
    let two = try outbox.trash(second, now: later)
    try check(two.op != one.op)
    try same(fields(two.body)["confirmed"] as? Int, 12)
    try same(sent(try only(place.deletions(mirror).decide(now: later)).stage), second)
  }
  test("a small group the server finds large becomes a question") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(["f1"]), now: start)
    let group = try only(deletions.decide(now: later))
    try check(sent(group.stage) != nil)
    let many = Refusal(status: 409, code: "CONFIRM_MANY", body: Data(#"{"files":60}"#.utf8))
    try deletions.serverAsks(group.id, many, now: later)
    try same(try only(deletions.decide(now: later)).stage, .ask(files: 60))
    try hear(mirror, [row("f1", seq: 11, state: "trashed")], seq: 11)
    try same(try only(deletions.decide(now: later)).stage, .putBack(["f1"]), "nothing is left to ask about")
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
    try same(try only(deletions.decide(now: almost)).stage, .wait)
    try deletions.add(vanished(["f2"], seen: 9), now: almost)
    try same(try only(deletions.decide(now: later)).stage, .wait, "one more has come")
    let request = sent(try only(deletions.decide(now: almost.addingTimeInterval(Deletions.quiet))).stage)
    try same(
      request?.items,
      [.init(id: "f1", seen: 10, baseContentV: "v1"), .init(id: "f2", seen: 9, baseContentV: "v1")])
    try check(request?.confirmed == nil, "nobody was asked")
    try deletions.add(vanished(["f3"]), now: later)
    try same(try deletions.decide(now: later).count, 2, "a group that has gone out does not grow")
  }
  test("one action stays one group when the system pauses in the middle of it") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    var now = start
    for file in 0..<12 {
      now.addTimeInterval(file == 6 ? 2.5 : 0.1)
      for (_, stage) in try deletions.decide(now: now) { try same(stage, .wait, "before file \(file)") }
      try deletions.add(vanished(["f\(file)"]), now: now)
    }
    try same(try only(deletions.decide(now: now.addingTimeInterval(Deletions.quiet))).stage, .ask(files: 12))
  }
  test("a clock that was set back does not hold a group for ever") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    try deletions.add(vanished(["f1"]), now: start)
    try check(sent(try only(deletions.decide(now: start.addingTimeInterval(-day))).stage) != nil)
  }
  test("the same deletion asked for again is not a new one") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(["f1"]), now: start)
    let request = sent(try only(deletions.decide(now: later)).stage)
    try place.deletions(mirror).add(vanished(["f1"]), now: later)
    try same(sent(try only(deletions.decide(now: later)).stage), request)
  }
  test("what vanishes while the question stands joins it") { place in
    let deletions = try place.deletions(place.mirror(thirty))
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.decide(now: later)
    let hour = start.addingTimeInterval(3600)
    try deletions.add(vanished(["f1"]), now: hour)
    try same(try only(deletions.decide(now: hour)).stage, .ask(files: 11))
  }
  test("a group that cannot be read deletes nothing") { place in
    let mirror = try place.mirror(thirty)
    _ = try place.deletions(mirror)
    let opened = #"{"opened":{"all":30,"epoch":"\#(epoch)","version":1}}"# + "\n"
    let one = #"{"vanished":{"at":1,"id":"f1","seen":10}}"# + "\n"
    let answered = #"{"answered":{"_0":"delete","entries":1,"files":1}}"# + "\n"
    let gone = #"{"all":30,"at":1,"files":{"f1":1},"group":"g"}"#
    let leaves = #"{"leaves":{"_0":\#(gone),"entries":1}}"# + "\n"
    let file = place.file("deletions").appendingPathComponent("g.group")
    func stage(_ text: String) throws -> Deletions.Stage {
      try Data(text.utf8).write(to: file)
      return try only(place.deletions(mirror).decide(now: later)).stage
    }
    for whole in [answered, leaves] { try check(sent(try stage(opened + one + whole)) != nil, "a whole one is read") }
    let broken = [
      "", one + answered, opened + "\n" + one + answered, opened + answered, opened + one + one + answered,
      opened + #"{"future":{}}"# + "\n" + one + answered, opened + opened + one + answered,
      opened.replacingOccurrences(of: #""version":1"#, with: #""version":2"#) + one + answered,
      opened + one + answered.dropLast(), opened + one + leaves.dropLast(), opened + leaves, opened + one + one + leaves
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
    try same(try place.deletions(mirror).decide(now: later).count, 0)
    works = true
    flushes = 0
    try deletions.add(vanished(["f1"]), now: start)
    try check(flushes > 0)
    try same(try only(place.deletions(mirror).decide(now: start)).stage, .wait)
    works = false
    _ = try await failure { _ = try deletions.decide(now: later) }
    try same(try only(place.deletions(mirror).decide(now: start)).stage, .wait, "nothing goes out unwritten")
  }
  test("nobody is asked about what they may not delete") { place in
    let deletions = try place.deletions(place.mirror(thirty, mayDelete: false))
    try deletions.add(vanished(oldIds), now: start)
    try same(try only(deletions.decide(now: later)).stage, .putBack(oldIds))
  }
  test("a group of another history of the space is put back") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    let id = try only(deletions.decide(now: later)).id
    _ = try deletions.answer(.delete, to: id, shown: 10, now: later)
    try mirror.startOver()
    try same(try only(deletions.decide(now: later)).stage, .wait, "there is no list to count with")
    let page: ListPage = try decode(listPage(thirty, cursor: 3, epoch: otherEpoch))
    try mirror.replace(with: page.items, from: page)
    try same(try only(deletions.decide(now: later)).stage, .putBack(oldIds))
  }
  test("a folder that is removed takes the question with it") { place in
    let mirror = try place.mirror(thirty)
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished(oldIds), now: start)
    _ = try deletions.decide(now: later)
    try deletions.folderLeaves()
    try same(try place.deletions(mirror).decide(now: later).count, 0)
    try same(try mirror.fileCount(), 30)
  }
  test("the extension writes a deletion down and the app asks about it") { place in
    let mirror = try place.mirror(thirty)
    let (writes, asks) = (try place.deletions(mirror), try place.deletions(mirror))
    try same(try asks.decide(now: start).count, 0)
    try writes.add(vanished(oldIds), now: start)
    let group = try only(asks.decide(now: later))
    try same(group.stage, .ask(files: 10))
    _ = try asks.answer(.putBack, to: group.id, shown: 10, now: later)
    try same(try only(writes.decide(now: later)).stage, .putBack(oldIds))
  }
  // One action in parts, with pauses that no number could foresee ------------------------------------------------

  test("sixty files in parts of ten become one question") { place in
    let torn = try Torn(place, files(1000))
    for n in 0..<5 { try check(sent(try torn.part(10)) != nil, "part \(n)") }
    try same(try torn.part(10), .ask(files: 60, gone: 50))
    try same(torn.went.count, 50, "the last part has not left")
    let id = try only(torn.deletions.decide(now: torn.now)).id
    guard case .putBack(let held, let gone) = try torn.deletions.answer(.putBack, to: id, shown: 60, now: torn.now)
    else { throw Broken(description: "not put back") }
    try same(Set(held + gone.flatMap { ($0.files ?? [:]).keys }), Set((0..<60).map { "f\($0)" }), "all of them return")
  }
  test("a restart between the parts forgets none of them") { place in
    let torn = try Torn(place, files(1000))
    for _ in 0..<5 { _ = try torn.part(10, restart: true) }
    try same(try torn.part(10, restart: true), .ask(files: 60, gone: 50))
    try torn.restart()
    torn.now.addTimeInterval(3600)
    try same(try only(torn.deletions.decide(now: torn.now)).stage, .ask(files: 60, gone: 50), "the window has stopped")
    let id = try only(torn.deletions.decide(now: torn.now)).id
    try same(try torn.deletions.answer(.delete, to: id, shown: 10, now: torn.now), .ask(files: 60, gone: 50))
    let request = sent(try torn.deletions.answer(.delete, to: id, shown: 60, now: torn.now))
    try same(request?.confirmed, 60)
    try same(request?.items.count, 10)
  }
  test("a third of a small space in parts becomes one question") { place in
    let torn = try Torn(place, files(30))
    try check(sent(try torn.part(4)) != nil)
    try check(sent(try torn.part(3)) != nil)
    try same(try torn.part(3), .ask(files: 10, gone: 7))
  }
  test("the parts are measured with the space before the first of them") { place in
    let torn = try Torn(place, files(33))
    for size in [4, 3, 3] { try check(sent(try torn.part(size)) != nil, "ten of 33 are not a third") }
    try same(try torn.part(1), .ask(files: 11, gone: 10))
  }
  test("ten minutes later it is another action") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(30)
    torn.now.addTimeInterval(Deletions.window)
    try check(sent(try torn.part(30)) != nil)
    try same(try torn.part(21), .ask(files: 51, gone: 30))
  }
  test("a clock that was set back forgets no part") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(30)
    torn.now.addTimeInterval(-day)
    try same(try torn.part(30), .ask(files: 60, gone: 30))
  }
  test("after an answer the count begins at nothing") { _ in
    for answer in [Deletions.Answer.delete, .putBack] {
      let torn = try Torn(try Place(), files(1000))
      _ = try torn.part(30)
      try same(try torn.part(30), .ask(files: 60, gone: 30))
      let id = try only(torn.deletions.decide(now: torn.now)).id
      if let request = sent(try torn.deletions.answer(answer, to: id, shown: 60, now: torn.now)) {
        try torn.take(request)
      }
      try torn.deletions.finish(id, now: torn.now)
      try torn.restart()
      try check(sent(try torn.part(50)) != nil, answer.rawValue)
    }
  }
  test("a question that was undone gives its parts back to the window") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(30)
    try same(try torn.part(30), .ask(files: 60, gone: 30))
    try torn.deletions.returned(Set((30..<60).map { "f\($0)" }))
    let group = try only(torn.deletions.decide(now: torn.now))
    try same(group.stage, .putBack([]))
    try torn.deletions.finish(group.id, now: torn.now)
    try torn.restart()
    try same(try torn.part(21), .ask(files: 51, gone: 30))
  }
  test("what has come back from the trash no longer counts") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(30)
    try torn.hear((0..<20).map { "f\($0)" }, "active")
    try check(sent(try torn.part(30)) != nil, "forty are missing")
  }
  test("a part that has not reached the server waits with the question") { place in
    let torn = try Torn(place, files(1000))
    torn.isOffline = true
    let first = sent(try torn.part(30))?.group ?? ""
    try same(try torn.part(30), .ask(files: 60))
    let question = try only(torn.deletions.decide(now: torn.now))
    try check(question.id != first)
    let other = try Place()
    try FileManager.default.copyItem(at: place.folder, to: other.file("copy"))
    if let request = sent(try torn.deletions.answer(.delete, to: question.id, shown: 60, now: torn.now)) {
      try same(request.items.count, 60)
    } else {
      throw Broken(description: "not sent")
    }
    let copy = try Deletions(folder: other.file("copy/deletions"), mirror: torn.mirror)
    guard case .putBack(let held, let gone) = try copy.answer(.putBack, to: question.id, shown: 60, now: torn.now)
    else { throw Broken(description: "not put back") }
    try same(held.count, 60)
    try same(gone.map(\.group), [first], "nobody knows whether the server has it")
  }
  test("a file that was under way when the question came joins it") { place in
    let mirror = try place.mirror(files(30))
    let deletions = try place.deletions(mirror)
    try deletions.add(vanished((0..<12).map { "f\($0)" }), now: start)
    try deletions.add(vanished(["f20"]), now: start.addingTimeInterval(3.5))
    try same(try deletions.decide(now: start.addingTimeInterval(4)).map(\.stage), [.ask(files: 12), .wait])
    let folder = place.file("deletions")
    let copy = place.file("copy")
    try FileManager.default.copyItem(at: folder, to: copy)
    let end = start.addingTimeInterval(7)
    let question = try only(deletions.decide(now: end))
    try same(question.stage, .ask(files: 13))
    // Cut off before the first question was taken away.
    for name in try FileManager.default.contentsOfDirectory(atPath: copy.path) where name.hasSuffix(".group") {
      if name != "\(question.id).group" {
        try FileManager.default.copyItem(at: copy.appendingPathComponent(name), to: folder.appendingPathComponent(name))
      }
    }
    try same(try only(place.deletions(mirror).decide(now: end)).stage, .ask(files: 13))
  }
  test("a file that vanishes while the server asks about few joins the question") { place in
    let deletions = try place.deletions(place.mirror(files(1000)))
    try deletions.add(vanished(["f0"]), now: start)
    let group = try only(deletions.decide(now: start.addingTimeInterval(3))).id
    try deletions.add(vanished(["f1"]), now: start.addingTimeInterval(3.5))
    let many = Refusal(status: 409, code: "CONFIRM_MANY", body: Data(#"{"files":60}"#.utf8))
    try deletions.serverAsks(group, many, now: start.addingTimeInterval(4))
    guard case .ask = try only(deletions.decide(now: start.addingTimeInterval(7))).stage else {
      throw Broken(description: "it was sent without a question")
    }
  }
  test("a question cut off from what has joined it is still one") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(30)
    let folder = place.file("deletions")
    let names = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".group") }
    try same(names.count, 1)
    let bytes = try Data(contentsOf: folder.appendingPathComponent(names[0]))
    try same(try torn.part(30), .ask(files: 60, gone: 30))
    try bytes.write(to: folder.appendingPathComponent(names[0]))
    try torn.restart()
    let group = try only(torn.deletions.decide(now: torn.now))
    try same(group.stage, .ask(files: 60, gone: 30))
    _ = try torn.deletions.answer(.putBack, to: group.id, shown: 60, now: torn.now)
    try torn.deletions.finish(group.id, now: torn.now)
    try torn.restart()
    try check(sent(try torn.part(50)) != nil, "the first part would count again")
  }
  test("after a part that cannot be read the next file is asked about") { _ in
    for damage in [{ $0.dropLast() }, { $0.prefix($0.count / 2) }, { _ in Data("noise".utf8) }, { _ in Data() }]
      as [(Data) -> Data]
    {
      let torn = try Torn(try Place(), files(1000))
      _ = try torn.part(50)
      let folder = torn.place.file("deletions")
      for name in try FileManager.default.contentsOfDirectory(atPath: folder.path) where name.hasSuffix(".group") {
        let file = folder.appendingPathComponent(name)
        try damage(Data(contentsOf: file)).write(to: file)
      }
      try torn.restart()
      let group = try only(torn.deletions.decide(now: torn.now))
      try same(group.stage, .unreadable)
      try torn.deletions.finish(group.id, now: torn.now)
      try same(try torn.part(1), .ask(files: 1))
    }
  }
  test("the server's question names what has gone before it too") { place in
    let torn = try Torn(place, files(1000))
    _ = try torn.part(5)
    torn.isOffline = true
    guard let request = sent(try torn.part(4)) else { throw Broken(description: "not sent") }
    let many = Refusal(status: 409, code: "CONFIRM_MANY", body: Data(#"{"files":9}"#.utf8))
    try torn.deletions.serverAsks(request.group, many, now: torn.now)
    try same(try only(torn.deletions.decide(now: torn.now)).stage, .ask(files: 9, gone: 5))
  }
}

/// Files that vanish in parts. A part that needs no question reaches the server at once, and is over.
private final class Torn {
  let place: Place
  let mirror: Mirror
  var deletions: Deletions
  var now = start
  var isOffline = false
  var went: [String] = []
  private var next = 0
  private var seq = 10

  init(_ place: Place, _ rows: [Fields]) throws {
    self.place = place
    mirror = try place.mirror(rows)
    deletions = try place.deletions(mirror)
  }
  func restart() throws { deletions = try place.deletions(mirror) }

  /// The next `count` files, and what has come of them five seconds later.
  func part(_ count: Int, restart: Bool = false) throws -> Deletions.Stage {
    let ids = (next..<next + count).map { "f\($0)" }
    next += count
    try deletions.add(vanished(ids), now: now)
    now.addTimeInterval(5)
    if restart { try self.restart() }
    var last: Deletions.Stage?
    for (group, stage) in try deletions.decide(now: now) {
      last = stage
      guard !isOffline, let request = sent(stage) else { continue }
      try take(request)
      try deletions.finish(group, now: now)
    }
    guard let last else { throw Broken(description: "nothing was decided") }
    return last
  }
  func take(_ request: TrashRequest) throws {
    went += request.items.map(\.id)
    try hear(request.items.map(\.id), "trashed")
  }
  func hear(_ ids: [String], _ state: String) throws {
    seq += 1
    try FolderCore.hear(mirror, ids.map { row($0, seq: seq, state: state) }, seq: seq)
  }
}
