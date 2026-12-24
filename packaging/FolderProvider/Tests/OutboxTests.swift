import Foundation

private let saved = "2027-01-15T10:00:00"
private func item(_ fields: Fields) throws -> SpaceItem { try decode(fields) }

func outboxTests() {
  test("an intent stays the same, byte for byte, until it is answered") { place in
    func ask(_ name: String, at now: Date) throws -> Outbox.Intent {
      try place.outbox().newFolder("t1", in: "root", named: name, epoch: epoch, now: now)
    }
    let first = try ask("A", at: start)
    let again = try ask("A", at: start.addingTimeInterval(60))
    try same(again, first, "after a restart too")
    try same(fields(first.body)["op"] as? String, first.op)
    try same(try place.outbox().count(), 1)
    let other = try ask("B", at: start)
    try check(other.op != first.op, "another wish under the same op")
    try same(try place.outbox().count(), 1)
  }
  test("a file that was saved again is another intent") { place in
    let outbox = try place.outbox()
    let file = try item(row("a", name: "a.txt", contentV: "v1"))
    try outbox.setBase(of: "a", to: "v1")
    func save(_ text: String) throws -> Outbox.Intent {
      try outbox.newVersion(
        of: file, in: "root", content: place.content(text), savedAt: saved, epoch: epoch, now: start)
    }
    let one = try save("one")
    try same(try save("one").op, one.op)
    try check(try save("two").op != one.op)
    let body = fields(try save("two").body)
    try same(body["itemId"] as? String, "a")
    try same(body["baseContentV"] as? String, "v1")
    try same(body["contentId"] as? String, try place.content("two").id)
    try same(body["savedAt"] as? String, saved)
  }
  test("a file is sent with the version of the disk and not of the mirror") { place in
    let outbox = try place.outbox()
    try outbox.setBase(of: "a", to: "mine")
    let mirror = try place.mirror([row("a", contentV: "theirs")])
    guard let file = try mirror.item("a") else { throw Broken(description: "no item") }
    let intent = try outbox.newVersion(
      of: file, in: "root", content: place.content("x"), savedAt: saved, epoch: epoch, now: start)
    try same(fields(intent.body)["baseContentV"] as? String, "mine")
  }
  test("without its outbox a changed file goes out without a base") { place in
    try place.outbox().setBase(of: "a", to: "mine")
    try Data(repeating: 0x41, count: 4096).write(to: Outbox.file(in: place.folder))
    for tail in ["-wal", "-shm"] { unlink(Outbox.file(in: place.folder).path + tail) }
    // The mirror has just been built anew and knows only the version of somebody else.
    let mirror = try place.mirror([row("a", contentV: "theirs")])
    let outbox = try place.outbox()
    guard let file = try mirror.item("a") else { throw Broken(description: "no item") }
    let intent = try outbox.newVersion(
      of: file, in: "root", content: place.content("old text"), savedAt: saved, epoch: epoch, now: start)
    try same(fields(intent.body)["itemId"] as? String, "a")
    try check(fields(intent.body)["baseContentV"] == nil, "a guessed base lays the old text over the new one")
  }
  test("an outbox of an unknown version is not touched") { place in
    let file = Outbox.file(in: place.folder)
    try { _ = try place.outbox().newFolder("t1", in: "root", named: "A", epoch: epoch, now: start) }()
    try { try Database(file).setVersion(99) }()
    let before = try Data(contentsOf: file)
    let error = try await failure { _ = try place.outbox() }
    try same(error as? Outbox.UnknownVersion, Outbox.UnknownVersion(version: 99))
    try same(try Data(contentsOf: file), before)
    try check(try !place.names().contains { $0.contains("aside") })
  }
  test("after ten refusals the person is told, and then it is tried once an hour") { place in
    let outbox = try place.outbox()
    let key = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start).key
    let error = Refusal(status: 500, code: "INTERNAL")
    for pause: TimeInterval in [1, 2, 4, 8, 16, 32, 60, 60, 60] {
      try same(try place.outbox().failed(key, error, now: start), .again(start.addingTimeInterval(pause)))
    }
    let hour = start.addingTimeInterval(3600)
    try same(try outbox.failed(key, error, now: start), .tell(again: hour))
    try same(try outbox.intent(key)?.isTold, true)
    try same(try outbox.due(epoch: epoch, now: hour.addingTimeInterval(-1)).count, 0)
    try same(try outbox.due(epoch: epoch, now: hour).count, 1)
    try outbox.retryNow(key)
    try same(try outbox.due(epoch: epoch, now: start).count, 1)
    try same(try outbox.intent(key)?.isTold, false)
  }
  test("a broken connection never becomes an error at the file") { place in
    let outbox = try place.outbox()
    let key = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start).key
    for _ in 1...30 {
      guard case .again = try outbox.failed(key, URLError(.notConnectedToInternet), now: start) else {
        throw Broken(description: "it gave up")
      }
    }
    try same(try outbox.intent(key)?.isTold, false)
  }
  test("the wait the server names is kept") { place in
    let outbox = try place.outbox()
    let key = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start).key
    let busy = Refusal(status: 429, code: "BUSY", retryAfter: 120)
    try same(try outbox.failed(key, busy, now: start), .again(start.addingTimeInterval(120)))
    try same(try outbox.due(epoch: epoch, now: start.addingTimeInterval(119)).count, 0)
  }
  test("an upload the server let go begins again once, with the same base") { place in
    let outbox = try place.outbox()
    try outbox.setBase(of: "a", to: "mine")
    let first = try outbox.newVersion(
      of: item(row("a")), in: "root", content: place.content("x"), savedAt: saved, epoch: epoch, now: start)
    let lost = Refusal(status: 409, code: "UPLOAD_EXPIRED")
    guard case .anew(let second) = try outbox.failed(first.key, lost, now: start) else {
      throw Broken(description: "not sent anew")
    }
    try check(second.op != first.op)
    var (one, two) = (fields(first.body), fields(second.body))
    try same(two["op"] as? String, second.op)
    (one["op"], two["op"]) = (nil, nil)
    try same(one as NSDictionary, two as NSDictionary)
    try same(try outbox.failed(first.key, lost, now: start), .tell(again: nil))
    try same(try outbox.count(), 0)
  }
  test("without room the file waits, and one that is too large is over") { place in
    let outbox = try place.outbox()
    let key = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start).key
    try same(try outbox.failed(key, Refusal(status: 409, code: "QUOTA"), now: start), .tell(again: nil))
    try same(try outbox.due(epoch: epoch, now: start.addingTimeInterval(day)).count, 0)
    try outbox.retryNow(key)
    try same(try outbox.due(epoch: epoch, now: start).count, 1)
    try same(try outbox.failed(key, Refusal(status: 409, code: "TOO_LARGE"), now: start), .tell(again: nil))
    try same(try outbox.count(), 0)
  }
  test("a refusal of the whole folder leaves every intent as it was") { place in
    let outbox = try place.outbox()
    let intent = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start)
    let codes = [
      (401, "UNAUTHORIZED"), (403, "RIGHT_LOST"), (403, "FOLDER_OFF"), (403, "MOUNT_CLOSED"), (409, "SPACE_BLOCKED"),
      (410, "CURSOR_EXPIRED")
    ]
    for (status, code) in codes {
      let refusal = Refusal(status: status, code: code)
      for _ in 1...11 { try same(try outbox.failed(intent.key, refusal, now: start), .stop) }
    }
    try same(try outbox.failed(intent.key, Refusal(status: 426, code: nil), now: start), .stop)
    try same(try outbox.intent(intent.key), intent)
  }
  test("an answer that decides ends the intent") { place in
    let outbox = try place.outbox()
    let file = try item(row("a", metaV: 4))
    for (status, code) in [(409, "VERSION_CHANGED"), (404, "GONE"), (404, "PARENT_GONE")] {
      guard let intent = try outbox.change(file, name: "b", parent: "folder", epoch: epoch, now: start) else {
        throw Broken(description: "no intent")
      }
      try same(try outbox.failed(intent.key, Refusal(status: status, code: code), now: start), .closed)
      try same(try outbox.count(), 0)
    }
  }
  test("a new file asked for twice is one file") { place in
    let outbox = try place.outbox()
    let intent = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start)
    try outbox.done(intent.key, item: "a", now: start)
    try same(try place.outbox().created("t1"), "a")
    try same(try outbox.count(), 0)
    try outbox.done("update:b", item: "b", now: start.addingTimeInterval(31 * day))
    try check(try outbox.created("t1") == nil, "a month is enough")
  }
  test("an intent of another history of the space is never sent") { place in
    let outbox = try place.outbox()
    _ = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start)
    try same(try outbox.due(epoch: otherEpoch, now: start).count, 0)
    try same(try outbox.due(epoch: epoch, now: start).count, 1)
  }
  test("a wish older than the memory of the server is looked at again") { place in
    let outbox = try place.outbox()
    let mirror = try place.mirror([row("a", metaV: 4), row("b", metaV: 5)])
    let month = start.addingTimeInterval(30 * day)
    func rename(_ id: String) throws -> Outbox.Intent {
      try outbox.change(item(row(id, metaV: 4)), name: "new", parent: "root", epoch: epoch, now: start)!
    }
    let (kept, changed) = (try rename("a"), try rename("b"))
    try same(try outbox.revived(kept, mirror: mirror, now: month.addingTimeInterval(-1)), kept)
    let anew = try outbox.revived(kept, mirror: mirror, now: month)
    try check(anew != nil && anew?.op != kept.op)
    try same(anew?.madeAt, month)
    try check(try outbox.revived(changed, mirror: mirror, now: month) == nil, "somebody has renamed it since")
    let trash = try outbox.trash(.init(epoch: epoch, group: "g", confirmed: nil, items: []), now: start)
    try check(try outbox.revived(trash, mirror: mirror, now: month) == nil)
    try same(try outbox.intent(changed.key), nil)
    try same(try outbox.intent(trash.key), nil)
  }
  test("the clock on the wall is written the same on every Mac") { _ in
    try same(WallClock.text(start, zone: TimeZone(secondsFromGMT: 7200)!), saved)
  }
}
