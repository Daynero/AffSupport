import Foundation

func journalTests() {
  test("a list is followed by the changes since its first page") { place in
    let server = FakeServer(
      .ok(listPage([row("a", seq: 3)], cursor: 10, after: "a")), .ok(listPage([row("b", seq: 14)], cursor: 10)),
      .ok(changesPage([row("b", seq: 14), row("c", seq: 15)], prev: 10, seq: 15)))
    let mirror = try place.mirror()
    let channel = try await Journal(client: place.client(server), mirror: mirror).catchUp()
    try same(channel, .init(name: Secret("space-folder:name"), hash: "hash"))
    try same(server.asked.map(\.path), ["/snapshot", "/snapshot", "/changes"])
    try same(server.asked[1].query, ["after": "a", "cursor": "10"])
    try same(server.asked[2].query["since"], "10")
    try same(try mirror.cursor, 15)
    try same(try mirror.children(of: "root", limit: 10).map(\.id), ["a", "b", "c"])
  }
  test("pages that do not belong together are asked again") { place in
    let server = FakeServer(
      .ok(listPage([row("a")], cursor: 10, after: "a")), .ok(listPage([row("b")], cursor: 10, mayDelete: false)),
      .ok(listPage([row("c")], cursor: 11, mayDelete: false)),
      .ok(changesPage([], prev: 11, seq: 11, mayDelete: false)))
    let mirror = try place.mirror()
    try await Journal(client: place.client(server), mirror: mirror).catchUp()
    try same(try mirror.children(of: "root", limit: 10).map(\.id), ["c"])
    try check(try !mirror.mayDelete)
  }
  test("an expired cursor renews the list and leaves the outbox alone") { place in
    let outbox = try place.outbox()
    let intent = try outbox.newFolder("t1", in: "root", named: "A", epoch: epoch, now: start)
    try outbox.setBase(of: "a", to: "mine")
    let mirror = try place.mirror([row("a"), row("b")], cursor: 10)
    let server = FakeServer(
      .refused(410, "CURSOR_EXPIRED", ["epoch": epoch]), .ok(listPage([row("a", contentV: "theirs")], cursor: 50)),
      .ok(changesPage([], prev: 50, seq: 50)))
    try await Journal(client: place.client(server), mirror: mirror).catchUp()
    try check(try mirror.item("b") == nil)
    try same(try mirror.cursor, 50)
    try same(try outbox.intent(intent.key), intent)
    try same(try outbox.base(of: "a"), "mine")
  }
  test("a file that came back leaves the trash of this Mac, however it is erased after it") { _ in
    // On the next page, in a signal, in the answer to a change of this computer, and in a new list that lacks it. Or the
    // process ended between the list and the trash, which are two files, and then come the news or a new list.
    let erased = changesPage([gone("a", seq: 12)], prev: 11, seq: 12)
    for way in 0..<6 {
      let place = try Place()
      let mirror = try place.mirror([row("a", state: "trashed"), row("b", state: "trashed")])
      let outbox = try place.outbox()
      for id in ["a", "b"] { try outbox.bin(try mirror.item(id)!, as: id) }
      var answers: [FakeServer.Answer] = [.ok(changesPage([row("a", seq: 11)], prev: 10, seq: 11, more: way == 0))]
      if way == 0 { answers.append(.ok(erased)) }
      if way >= 4 {
        answers = way == 4 ? [.ok(erased)] : []
        try check(try mirror.apply(epoch: epoch, prev: 10, seq: 11, items: rows([row("a", seq: 11)])) == .applied)
      }
      if way == 3 || way == 5 {
        answers += [
          .refused(410, "CURSOR_EXPIRED", ["epoch": epoch]),
          .ok(listPage([row("b", seq: 1, state: "trashed")], cursor: 50)), .ok(changesPage([], prev: 50, seq: 50))
        ]
      }
      let server = FakeServer(answers.map { answer in { _ in answer } })
      let journal = Journal(client: try place.client(server), mirror: mirror, outbox: outbox)
      try await journal.catchUp()
      switch way {
      case 1: try await journal.hear(decode(erased))
      case 2: try await journal.absorb(decode(erased))
      case 3: try await journal.catchUp()
      default: break
      }
      try check(try mirror.item("a") == nil, "\(way)")
      try same(try outbox.binned(), ["b"], "\(way)")
    }
  }
  test("what was erased in a folder is looked for from the very answer that says the folder is back") { place in
    // The system may ask about the file before it hears any news.
    let mirror = try place.mirror([row("d", "folder", state: "trashed"), row("f", in: "d", state: "trashed")])
    let outbox = try place.outbox()
    try outbox.bin(try mirror.item("d")!, as: "d")
    try outbox.setBase(of: "f", to: "v1")
    try check(try mirror.apply(epoch: epoch, prev: 10, seq: 11, items: rows([gone("f", seq: 11)])) == .applied)
    let server = FakeServer([{ _ in .ok(changesPage([row("d", "folder", seq: 12)], prev: 11, seq: 12)) }])
    try await Journal(client: try place.client(server), mirror: mirror, outbox: outbox).catchUp()
    try same(try outbox.seeks("f"), true)
  }
  test("what an answer has in the trash has not arrived in its folder") { place in
    let mirror = try place.mirror([row("d", "folder"), row("a", in: "d"), row("b", in: "d")], cursor: 10)
    let outbox = try place.outbox()
    for id in ["a", "b"] { try outbox.take(id, along: ["d"]) }
    let journal = Journal(client: try place.client(FakeServer([])), mirror: mirror, outbox: outbox)
    let items = [row("a", in: "d", seq: 11, state: "trashed"), row("b", in: "d", seq: 11)]
    try await journal.absorb(decode(change(items, prev: 10, seq: 11)))
    try same(try outbox.landed(), ["b"])
  }
  test("another history of the space changes nothing on the disk") { place in
    let mirror = try place.mirror([row("a")], cursor: 10)
    let answers: [[FakeServer.Answer]] = [
      [.refused(410, "CURSOR_EXPIRED", ["epoch": otherEpoch])],
      [.refused(410, "CURSOR_EXPIRED"), .ok(listPage([], cursor: 3, epoch: otherEpoch))],
      [.ok(changesPage([], prev: 10, seq: 10, epoch: otherEpoch))]
    ]
    for turn in answers {
      let server = FakeServer(turn.map { answer in { _ in answer } })
      let journal = Journal(client: try place.client(server), mirror: mirror)
      let error = try await failure { try await journal.catchUp() }
      try same(error as? Journal.OtherHistory, Journal.OtherHistory(epoch: otherEpoch))
      try same(try mirror.epoch, epoch)
      try same(try mirror.cursor, 10)
      try check(try mirror.item("a") != nil)
    }
  }
  test("a signal that joins the cursor asks nothing, any other asks the journal") { place in
    let mirror = try place.mirror([], cursor: 10)
    let server = FakeServer(.ok(changesPage([row("b", seq: 12), row("c", seq: 13)], prev: 11, seq: 13)))
    let journal = Journal(client: try place.client(server), mirror: mirror)
    func signal(_ prev: Int, _ seq: Int, _ items: [Fields]?) throws -> SpaceSignal {
      try decode(["epoch": epoch, "prev": prev, "seq": seq, "items": orNull(items)] as Fields)
    }
    try await journal.hear(signal(10, 11, [row("a", seq: 11)]))
    try await journal.hear(signal(10, 11, [row("a", seq: 11)]))
    try same(server.asked.count, 0)
    try await journal.hear(signal(12, 13, [row("c", seq: 13)]))
    try same(server.asked.first?.query["since"], "11")
    try same(try mirror.cursor, 13)
  }
  test("a server that goes in circles is not asked for ever") { place in
    let mirror = try place.mirror([], cursor: 10)
    let server = FakeServer(.ok(changesPage([], prev: 10, seq: 10, more: true)))
    let journal = Journal(client: try place.client(server), mirror: mirror)
    let error = try await failure { try await journal.catchUp() }
    try check(error is Journal.GoesInCircles, "\(error)")
  }
  test("a missed signal is reported once") { place in
    let mirror = try place.mirror([], cursor: 10)
    let server = FakeServer(
      .ok(changesPage([row("a", seq: 11)], prev: 10, seq: 11, more: true)),
      .ok(changesPage([row("b", seq: 12)], prev: 11, seq: 12)))
    try await Journal(client: place.client(server), mirror: mirror).catchUp(missed: true)
    try same(server.asked.map { $0.query["missed"] }, ["true", nil])
    try same(try mirror.cursor, 12)
  }
  test("our own change is seen by the person only when all before it was") { place in
    let mirror = try place.mirror([], cursor: 10)
    let server = FakeServer(.ok(changesPage([row("c", seq: 13), row("d", seq: 14)], prev: 12, seq: 14)))
    let journal = Journal(client: try place.client(server), mirror: mirror)
    try mirror.tell(9)
    try await journal.absorb(decode(change([row("a", seq: 11)], prev: 10, seq: 11)))
    try same(try mirror.told, 9, "number 10 was not shown yet")
    try mirror.tell(11)
    try await journal.absorb(decode(change([row("b", seq: 12)], prev: 11, seq: 12)))
    try same(try mirror.told, 12)
    try await journal.absorb(decode(change([row("d", seq: 14)], prev: 12, seq: 14, complete: false)))
    try same(try mirror.cursor, 14)
    try same(try mirror.told, 12)
    try same(server.asked.count, 1)
  }
}
