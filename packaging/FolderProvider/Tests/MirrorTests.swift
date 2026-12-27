import Foundation

private struct Messages: Decodable {
  struct Message: Decodable {
    let name: String, cursor: Int, epoch: String, prev: Int, seq: Int, items: [Int]?, complete: Bool
    let result: String, cursorAfter: Int
  }
  let messages: [Message]
}

func rows(_ fields: [Fields]) throws -> [SpaceRow] { try decode(fields) }

func mirrorTests() {
  test("the cursor moves only over what has come whole") { _ in
    for message in try examples("journal", as: Messages.self).messages {
      let mirror = try Place().mirror([], cursor: message.cursor)
      let items = try message.items.map { numbers in try rows(numbers.map { row("n\($0)", seq: $0) }) }
      let applied =
        try message.complete
        ? mirror.apply(
          epoch: message.epoch == "same" ? epoch : otherEpoch, prev: message.prev, seq: message.seq, items: items)
        : mirror.apply(epoch: epoch, prev: message.prev, seq: message.seq, items: items ?? [], complete: false)
      try same("\(applied)", message.result, message.name)
      try same(try mirror.cursor, message.cursorAfter, message.name)
    }
  }
  test("a signal without its rows does not move the cursor") { place in
    let mirror = try place.mirror([], cursor: 10)
    try same(try mirror.apply(epoch: epoch, prev: 10, seq: 40, items: nil), .gap)
    try same(try mirror.cursor, 10)
    try same(try Place().mirror().apply(epoch: epoch, prev: 0, seq: 1, items: []), .noList)
  }
  test("an older state of a row never replaces a newer one") { place in
    let mirror = try place.mirror([row("a", seq: 9, name: "new")], cursor: 10)
    _ = try mirror.apply(epoch: epoch, prev: 10, seq: 11, items: rows([row("a", seq: 7, name: "old")]))
    try same(try mirror.item("a")?.name, "new")
  }
  test("a late answer does not bring back an erased row") { place in
    let mirror = try place.mirror([], cursor: 10)
    let late = try rows([row("ghost", seq: 8), row("b", seq: 11)])
    _ = try mirror.apply(epoch: epoch, prev: 5, seq: 11, items: late)
    try check(try mirror.item("ghost") == nil)
    try check(try mirror.item("b") != nil)
  }
  test("what is not in a new list was erased, and what is newer stays") { place in
    let mirror = try place.mirror([row("a"), row("b")], cursor: 10)
    try same(try mirror.apply(epoch: epoch, prev: 24, seq: 25, items: rows([row("c", seq: 25)])), .gap)
    let page: ListPage = try decode(listPage([row("a")], cursor: 20))
    try check(try mirror.replace(with: page.items, from: page))
    try check(try mirror.item("b") == nil)
    try check(try mirror.item("c") != nil)
    try same(try mirror.cursor, 20)
  }
  test("a list older than the cursor is not taken") { place in
    let mirror = try place.mirror([row("a")], cursor: 10)
    let other = try place.mirror()
    let page: ListPage = try decode(listPage([], cursor: 9))
    try check(try !other.replace(with: page.items, from: page))
    try same(try mirror.cursor, 10)
    try check(try mirror.item("a") != nil)
  }
  test("the system never steps over a row that is still missing") { place in
    let mirror = try place.mirror([row("a", seq: 5)], cursor: 10)
    _ = try mirror.apply(epoch: epoch, prev: 14, seq: 15, items: rows([row("c", seq: 15)]))
    try same(try mirror.changes(after: 0, limit: 10).map(\.id), ["a"])
    _ = try mirror.apply(epoch: epoch, prev: 10, seq: 15, items: rows([row("b", seq: 12), row("c", seq: 15)]))
    try same(try mirror.changes(after: 5, limit: 10).map(\.id), ["b", "c"])
    try same(try mirror.changes(after: 5, limit: 1).map(\.id), ["b"])
  }
  test("an erased row leaves its mark for the system") { place in
    let mirror = try place.mirror([row("a", seq: 5)], cursor: 10)
    _ = try mirror.apply(epoch: epoch, prev: 10, seq: 11, items: rows([gone("a", seq: 11)]))
    try same(try mirror.changes(after: 10, limit: 10), [.gone(id: "a", seq: 11)])
    try check(try mirror.item("a") == nil)
    try same(try mirror.children(of: "root", limit: 10).count, 0)
  }
  test("a file of an erased folder goes to the nearest one that is alive") { place in
    let folders = [row("a", "folder"), row("b", in: "a", "folder"), row("c", in: "b", "folder")]
    let mirror = try place.mirror(folders, cursor: 10)
    let erased = [gone("c", seq: 11), row("b", in: "a", "folder", seq: 12, state: "trashed")]
    _ = try mirror.apply(epoch: epoch, prev: 10, seq: 12, items: rows(erased))
    try same(try mirror.nearestLive("c"), "a")
    _ = try mirror.apply(epoch: epoch, prev: 12, seq: 13, items: rows([row("a", "folder", seq: 13, state: "trashed")]))
    try same(try mirror.nearestLive("c"), "root")
    try same(try mirror.nearestLive("nobody"), "root")
  }
  test("nothing under a folder in the trash is in the folder") { place in
    let mirror = try place.mirror(
      [row("a", "folder", state: "trashed"), row("b", in: "a", "folder"), row("x", in: "b"), row("y")])
    try check(try !mirror.isLive("x"))
    try check(try mirror.isLive("y"))
    try same(try mirror.fileCount(), 1)
  }
  test("only files count, and each of them once") { place in
    let mirror = try place.mirror([
      row("a", "folder"), row("b", in: "a", "folder"), row("cat", in: "a", "catalog"), row("x", in: "b"),
      row("y", in: "a"), row("z"), row("old", in: "a", state: "trashed")
    ])
    try same(try mirror.fileCount(), 3)
    try same(try mirror.files(leavingWith: ["a", "b", "x", "y", "cat", "old"]), 2)
    try same(try mirror.files(leavingWith: ["z", "nobody"]), 1)
    try same(try mirror.tops(of: ["a", "b", "x", "old", "z"]), ["a", "z"])
  }
  test("what the person has seen only grows, until the history is another") { place in
    let mirror = try place.mirror([], cursor: 10)
    try mirror.tell(8)
    try mirror.tell(5)
    try same(try mirror.told, 8)
    let page: ListPage = try decode(listPage([], cursor: 3, epoch: otherEpoch))
    try check(try mirror.replace(with: page.items, from: page))
    try same(try mirror.told, 0)
    try same(try mirror.cursor, 3)
  }
  test("a mirror of an unknown version is put aside whole") { place in
    let file = Mirror.file(in: place.folder)
    do {
      let other = try Database(file)
      try other.run("create table future(x)")
      try other.run("insert into future values(7)")
      try other.setVersion(99)
    }
    try check(try place.mirror().cursor == nil)
    let aside = try place.names().filter { $0.hasPrefix("mirror-1-aside-") && $0.hasSuffix(".sqlite") }
    try same(aside.count, 1)
    guard let name = aside.first else { return }
    let kept = try Database(place.file(name))
    try same(try kept.version, 99)
    try same(try kept.rows("select x from future") { $0.int(0) }, [7])
  }
  test("a ruined mirror is built anew, a busy one is not ruined") { place in
    try Data(repeating: 0x41, count: 4096).write(to: Mirror.file(in: place.folder))
    try same(try place.mirror([row("a")]).fileCount(), 1)
    try check(!Database.Failure(code: 5, message: "busy").isRuined)
    try check(!Database.Failure(code: 13, message: "full").isRuined)
  }
  test("a write to the disk is flushed or did not happen") { place in
    let url = place.file("lines")
    var flushed: [Data] = []
    let watch: Durable.Flush = { _ in
      flushed.append((try? Data(contentsOf: url)) ?? Data())
      return true
    }
    try Durable.append(Data("one\n".utf8), to: url, flush: watch)
    try same(flushed.first, Data("one\n".utf8), "the line, before anybody hears of it")
    try same(flushed.count, 2, "the file and its name in the folder")
    _ = try await failure { try Durable.append(Data("two\n".utf8), to: url) { _ in false } }
    try same(try Data(contentsOf: url), Data("one\n".utf8))
    _ = try await failure { try Durable.replace(url, with: Data("three".utf8)) { _ in false } }
    try same(try Data(contentsOf: url), Data("one\n".utf8))
    try same(try place.names(), ["lines"], "no drafts are left")
    let new = place.file("new")
    _ = try await failure { try Durable.append(Data("x".utf8), to: new) { _ in false } }
    try check(!FileManager.default.fileExists(atPath: new.path))
  }
}
