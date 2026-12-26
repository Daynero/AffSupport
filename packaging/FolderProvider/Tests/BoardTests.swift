import Foundation

/// Gives bytes as the storage does, in turn, and remembers what it was asked.
final class Storage: Loader {
  typealias Answer = (URLRequest, URL) throws -> Int
  private var answers: [Answer]
  private(set) var asked: [URLRequest] = []
  init(_ answers: [Answer]) { self.answers = answers }

  static func add(_ text: String, to file: URL) throws -> Int {
    if !FileManager.default.fileExists(atPath: file.path) { try Data().write(to: file) }
    let handle = try FileHandle(forWritingTo: file)
    defer { try? handle.close() }
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(text.utf8))
    return 206
  }
  func load(_ request: URLRequest, into file: URL, progress: @escaping (Int64) -> Void) async throws -> Int {
    asked.append(request)
    if answers.isEmpty { throw Broken(description: "one request too many") }
    return try answers.removeFirst()(request, file)
  }
  var ranges: [String?] { asked.map { $0.value(forHTTPHeaderField: "range") } }
}

private let ukrainian = Phrases(.uk)
private let english = Phrases(.en)

func boardTests() {
  appTests()
  faceTests()
  bellTests()
  loadTests()
}

// What the app shows -----------------------------------------------------------------------------------

private func appTests() {
  test("one notice for each kind, and it is new with every entry") { place in
    let board = try Board(folder: place.file("board"))
    let one = Board.Entry(item: "a", name: "a.mp4", reason: .catalog)
    try board.add(.returned, one)
    try board.add(.returned, .init(item: "b", name: "b.mp4", reason: .noRight))
    try board.add(.returned, one)
    try same(try board.event(.returned)?.number, 2, "the same once more is nothing new")
    try board.add(.returned, .init(item: "a", name: "a.mp4", reason: .noRight))
    let event = try board.event(.returned)
    try same(event?.number, 3)
    try same(event?.entries.map(\.item), ["b", "a"], "one for each file")
    try same(try board.event(.launched), nil)
    try board.dismiss(.returned, item: "b")
    try same(try board.event(.returned)?.entries.map(\.item), ["a"])
    try board.dismiss(.returned)
    try same(try board.event(.returned), nil)
  }
  test("closing a notice closes what the person has seen of it") { place in
    let board = try Board(folder: place.file("board"))
    try board.add(.returned, .init(item: "a", name: "a.mp4", reason: .catalog))
    try board.add(.returned, .init(item: "b", name: "b.mp4", reason: .catalog))
    try board.dismiss(.returned, upTo: 1)
    try same(try board.event(.returned)?.entries.map(\.item), ["b"])
    try board.dismiss(.returned, upTo: 2)
    try same(try board.event(.returned), nil)
    // The same press comes once more, and by now there is something else.
    try board.add(.returned, .init(item: "c", name: "c.mp4", reason: .catalog))
    try board.dismiss(.returned, upTo: 2)
    try same(try board.event(.returned)?.entries.map(\.number), [3])
  }
  test("the app opens what was asked for just now, and once") { place in
    let board = try Board(folder: place.file("board"))
    let address = URL(string: "https://soty.test/team/one?item=f")!
    try same(try board.toOpen(now: start), nil)
    try board.open(address, now: start)
    try same(try board.toOpen(now: start.addingTimeInterval(1)), address)
    try same(try board.toOpen(now: start.addingTimeInterval(1)), nil)
    try board.open(address, now: start)
    try same(try board.toOpen(now: start.addingTimeInterval(11)), nil, "nobody waits for it any more")
    try same(try board.toOpen(now: start.addingTimeInterval(1)), nil)
  }
  test("a board that is only half there is an empty one") { place in
    let board = try Board(folder: place.file("board"))
    try board.change { $0.waiting = 3 }
    try board.add(.returned, .init(item: "a", name: "a.mp4", reason: .catalog))
    for name in ["state", "returned"] {
      let file = place.file("board/\(name).json")
      try Data(contentsOf: file).dropLast(5).write(to: file)
    }
    try same(try board.state(), Board.State())
    try same(try board.event(.returned), nil)
    try board.add(.returned, .init(item: "b", name: "b.mp4", reason: .catalog))
    try same(try board.event(.returned)?.entries.map(\.item), ["b"])
  }
  test("the app reads the board in the form it is described in") { place in
    let board = try Board(folder: place.file("board"))
    try board.change { state in
      state.questions = [.init(group: "g", files: 60, gone: 50, until: 1.5, folder: "Films", catalogs: 2)]
      state.left = [.init(group: "h", files: 50, until: 2.5)]
      state.problems = [.init(item: "a", name: "a.mp4", code: "QUOTA", at: 3.5)]
    }
    let state = String(decoding: try Data(contentsOf: place.file("board/state.json")), as: UTF8.self)
    try same(
      state,
      #"{"connection":"good","left":[{"files":50,"group":"h","until":2.5}],"#
        + #""problems":[{"at":3.5,"code":"QUOTA","item":"a","name":"a.mp4"}],"#
        + #""questions":[{"catalogs":2,"files":60,"folder":"Films","gone":50,"group":"g","until":1.5}],"#
        + #""version":1,"waiting":0}"#)
    try board.add(.replaced, .init(item: "a", name: "a/b", reason: .inUse(["C"]), newItem: "n", newName: "a 2"))
    let event = String(decoding: try Data(contentsOf: place.file("board/replaced.json")), as: UTF8.self)
    try same(
      event,
      #"{"entries":[{"item":"a","name":"a/b","newItem":"n","newName":"a 2","number":1,"#
        + #""offline":false,"reason":{"code":"inUse","names":["C"]}}],"kind":"replaced","number":1,"version":1}"#)
  }
  test("a reason of a newer version is no reason to read nothing") { _ in
    let all: [Reason] = [
      .catalog, .inUse(["A", "B"]), .noRight, .changed, .person, .kept, .launched(["L"])
    ]
    for reason in all {
      try same(try JSONDecoder().decode(Reason.self, from: JSONEncoder().encode(reason)), reason)
    }
    let newer: Reason = try decode(["code": "eaten", "names": [1]] as Fields)
    try same(newer, .kept)
  }
  test("the windows of the Finder say what the design says") { _ in
    try same(ukrainian.held(by: ["А"]), "Відео потрібне каталогу „А“. Каталог видаляють у Soty")
    try same(ukrainian.held(by: ["А", "Б", "В"]), "Відео потрібне каталогам „А“, „Б“ і ще 1. Каталоги видаляють у Soty")
    try same(ukrainian.catalog, "Каталог лишиться. Видаляють його в Soty")
    try same(
      ukrainian.folder(10, first: ["А", "Б"]), "У теці 10 каталогів: „А“, „Б“ і ще 8. Вони та їхні відео лишаться")
    try same(ukrainian.folder(1, first: ["А"]), "У теці каталог „А“. Він і його відео лишаться")
    try same(ukrainian.folder(2, first: ["А", "Б"]), "У теці 2 каталоги: „А“, „Б“. Вони та їхні відео лишаться")
    try same(english.held(by: ["A"]), "Catalogue “A” needs this video. Catalogues are deleted in Soty")
    try same(
      english.folder(10, first: ["A", "B"]), "The folder has 10 catalogues: “A”, “B” and 8 more. They stay with their videos")
    let counted = [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 111, 112].map { Phrase.Counted.files($0).both }
    let (one, few, many) = ("файл", "файли", "файлів")
    try same(counted.map(\.uk), [many, one, few, few, many, many, many, many, one, few, many, many])
    try same(counted.map(\.en), counted.indices.map { $0 == 1 ? "file" : "files" })
  }
  test("the folder of one space is found by what the system calls it") { place in
    for domain in ["", "..", "a/b", "../x", "a b", "é"] {
      try check(Shelf(group: place.folder, domain: domain) == nil, domain)
    }
    guard let shelf = Shelf(group: place.folder, domain: "Space-1") else { throw Broken(description: "no shelf") }
    try same(shelf.settings(), nil)
    let settings = Shelf.Settings(
      base: FakeServer.base, site: URL(string: "https://soty.test/team/s")!, name: "Space")
    try shelf.save(settings)
    try same(shelf.settings(), settings)
    let file = place.file("Folders/Space-1/folder.json")
    let whole = try Data(contentsOf: file)
    try whole.dropLast(4).write(to: file)
    try same(shelf.settings(), nil, "half of it")
    var newer = settings
    newer.version = 2
    try shelf.save(newer)
    try same(shelf.settings(), nil, "of a newer Soty")
  }
  test("without a pass nobody is let in, and a damaged one is none") { place in
    guard let shelf = Shelf(group: place.folder, domain: "s") else { throw Broken(description: "no shelf") }
    try shelf.save(.init(base: FakeServer.base, site: URL(string: "https://soty.test/team/s")!, name: "Space"))
    try check(try shelf.open(.init(), transport: FakeSpace()) == nil)
    _ = try shelf.passes.create()
    try check(try shelf.open(.init(), transport: FakeSpace()) != nil)
    let file = place.file("Folders/s/pass.json")
    try Data(contentsOf: file).dropLast(4).write(to: file)
    try check(try shelf.open(.init(), transport: FakeSpace()) == nil)
    _ = try shelf.passes.create()
    try check(try shelf.open(.init(), transport: FakeSpace()) != nil, "the person has signed in again")
  }
  test("a file is finished when the copy is the file and it is quiet") { _ in
    func look(_ size: Int64, _ changed: TimeInterval) -> Stillness.Look {
      .init(size: size, changed: start.addingTimeInterval(changed))
    }
    func isFinished(
      _ given: Stillness.Look, _ live: Stillness.Look?, since: TimeInterval = 0, at now: TimeInterval
    ) -> Bool {
      Stillness.isFinished(
        given: given, live: live, since: start.addingTimeInterval(since), now: start.addingTimeInterval(now))
    }
    let megabyte: Int64 = 1 << 20
    try check(!isFinished(look(megabyte, -60), look(16 * megabyte, 0), at: 15), "the program has it open")
    try check(!isFinished(look(megabyte, -60), look(megabyte, -30), at: 15), "written over")
    // The copy has another time for good. After a minute it goes all the same, and only when it is as large.
    try check(!isFinished(look(megabyte, -60), look(megabyte, 0), at: 59))
    try check(isFinished(look(megabyte, -60), look(megabyte, 0), at: 60))
    try check(!isFinished(look(megabyte - 1, 0), look(megabyte, 0), at: 3600))
    try check(!isFinished(look(megabyte, 0), look(megabyte, 0), at: 9))
    try check(isFinished(look(megabyte, 0), look(megabyte, 0), at: 10))
    try check(isFinished(look(megabyte, 0), look(megabyte, 0.0001), at: 11), "the last digits of a time")
    try check(!isFinished(look(megabyte, 0), nil, at: 9), "it cannot be seen, and the copy is all there is")
    try check(isFinished(look(megabyte, 0), nil, at: 10))
    try check(!isFinished(look(megabyte, 900), look(megabyte, 900), since: 1, at: 10), "from the future")
    try check(isFinished(look(megabyte, 900), look(megabyte, 900), since: 1, at: 11))
  }
}

// What the Finder shows --------------------------------------------------------------------------------

private func faceTests() {
  test("a catalogue and its videos are held, and a folder says how many it has") { place in
    let rows = [
      row("d", "folder"), row("e", in: "d", "folder"), row("c", in: "e", "catalog", name: "A"), row("v", in: "d"),
      row("w", in: "d")
    ]
    let desk = try await Desk(place, rows)
    func face(_ id: String) async throws -> Face {
      guard let face = try await desk.folder.face(of: id, english) else { throw Broken(description: "no \(id)") }
      return face
    }
    let before = try await face("v")
    try check(!before.isHeld)
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    desk.space.catalogs = ["c": ["v"]]
    desk.space.change("c", [:])
    try await desk.hear()
    let video = try await face("v")
    try check(video.isHeld)
    try check(video.version != before.version, "the system must see that it is another")
    try same(video.warning, english.held(by: ["A"]))
    let free = try await face("w")
    try check(!free.isHeld)
    try same(free.warning, nil)
    let catalog = try await face("c")
    try check(catalog.isHeld)
    try same(catalog.warning, english.catalog)
    try same([catalog, video].map(\.filename), ["A.sotycatalog", video.item.name], "the program is chosen by the ending")
    let folder = try await face("d")
    try check(!folder.isHeld)
    try same(folder.catalogs, 1)
    try same(folder.warning, english.folder(1, first: ["A"]))
    let news = try desk.folder.news(since: anchor.text, english)
    try same(news?.changed.map(\.item.id).sorted(), ["c", "d", "e", "v"])
    try same([folder, catalog, free].map(\.contentVersion), ["folder", "catalog", "v1"])
  }
  test("the trash of this Mac has what was thrown away here") { place in
    let desk = try await Desk(place, files(9))
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    try await desk.remove(["f0"])
    try await desk.settle()
    _ = try await desk.folder.remove("f0", named: "f0 08.00.00", .trash, base: nil)
    desk.space.change("f1", ["state": "trashed"])
    try await desk.hear()
    let bin = try desk.folder.trash(english)
    try same(bin.map(\.item.id), ["f0"])
    try same(bin.map(\.nameInBin), ["f0 08.00.00"], "the name the system has given it")
    try check(Face.isFromTrash(bin[0].version))
    let live = try await desk.folder.face(of: "f2", english)
    try same(live.map { Face.isFromTrash($0.version) }, false)
    try same(try await desk.folder.face(of: "f1", english), nil)
    let news = try desk.folder.news(since: anchor.text, english)
    try same(news?.changed.map(\.item.id), ["f0"])
    try same(news?.gone, ["f1"])
    try same(try desk.folder.children(of: "root", after: "", english).faces.count, 7)
  }
  test("what was thrown away here stays in the trash of this Mac before the system asks again") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("g", in: "d")] + files(9))
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    // The system has its answer only when it asks again, and the news of the space may come before that.
    for id in ["f0", "d"] { _ = try await desk.folder.remove(id, named: "\(id) 08.00.00", .trash, base: nil) }
    try await desk.remove(["f1"], .erase)
    desk.space.change("f5", ["name": "other"])
    try await desk.hear()
    try same(try desk.folder.trash(english).count, 0, "the space has not heard of it")
    try same(try await desk.folder.face(of: "f0", english)?.nameInBin, nil)
    try await desk.settle()
    let news = try desk.folder.news(since: anchor.text, english)
    try same(news?.gone, ["f1"])
    let bin = try news?.changed.filter { $0.nameInBin != nil } ?? []
    try same(bin.map(\.item.id).sorted(), ["d", "f0"])
    try same(bin.map(\.nameInBin).compactMap { $0 }.sorted(), ["d 08.00.00", "f0 08.00.00"])
    try check(try await desk.folder.face(of: "g", english) != nil, "it lies in that folder")
    // Erased in Soty before the system asks again, and then the person empties the trash of the Mac.
    desk.space.erase("f0")
    try await desk.hear()
    try same(try desk.folder.news(since: anchor.text, english)?.gone, ["f1"])
    guard case .item(let row, _) = try await desk.folder.remove("f0", named: "f0 08.00.00", .trash, base: nil) else {
      throw Broken(description: "the system would take it out of the trash")
    }
    try same(row.state, .trashed)
    try same(try await desk.remove(["f0"], .erase), [.removed])
    try same(try desk.folder.outbox.binned(), ["d"])
  }
  test("what lies in its place again is not in the trash of this Mac") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0"])
    try same(try desk.folder.outbox.binned(), ["f0"])
    _ = try await desk.edit("f0", parent: "root")
    desk.space.change("f5", ["name": "other"])
    try await desk.hear()
    try same(try desk.folder.outbox.binned(), [])
    // Kept by the server, or by the answer of the person.
    try await desk.remove(["f1"])
    try desk.folder.outbox.returns("f1", .person)
    desk.space.change("f5", ["name": "another"])
    try await desk.hear()
    try same(try desk.folder.outbox.binned(), [])
  }
  test("the trash of this Mac has only what lies in it, however the deletion ends") { _ in
    for end in ["the person", "the server", "⌘Z", "a new process"] {
      let desk = try await Desk(try Place(), files(60))
      let gone = (0..<(end == "the person" ? 20 : 1)).map { "f\($0)" }
      desk.space.mayDelete = end != "the server"
      try await desk.remove(gone)
      if end == "a new process" { try await desk.open() }
      if end == "⌘Z" { _ = try await desk.edit("f0", parent: "root") }
      try same(try desk.folder.outbox.binned(), gone.sorted(), end)
      try await desk.settle()
      if end == "the person" {
        try same(try desk.folder.outbox.binned(), gone.sorted(), "it lies there while the question stands")
        try await desk.answer(.putBack)
      }
      desk.space.change("f50", ["name": "other"])
      try await desk.hear()
      let isGone = end == "a new process"
      try same(try desk.folder.outbox.binned(), isGone ? ["f0"] : [], end)
      try same(desk.space.state("f0"), isGone ? "trashed" : "active", end)
    }
  }
  test("a file that was thrown away before its folder stays in the trash of this Mac") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("f", in: "d"), row("h", in: "d")] + files(9))
    try await desk.remove(["f", "d"])
    try await desk.settle()
    try same(desk.space.trashed, [["d"]], "the space hears only of the folder")
    desk.space.change("f5", ["name": "other"])
    try await desk.hear()
    try same(try desk.folder.outbox.binned(), ["d", "f"])
    guard case .item(let row, _) = try await desk.folder.remove("f", named: "f", .trash, base: nil) else {
      throw Broken(description: "the system would take it out of the trash")
    }
    try same(row.state, .trashed)
    try same(try desk.folder.outbox.binned(), ["d", "f"])
    guard case .item(let other, _) = try await desk.remove(["h"])[0] else {
      throw Broken(description: "the person has laid it beside its folder")
    }
    try same(other.state, .trashed)
    try same(try desk.folder.outbox.binned(), ["d", "f", "h"])
    desk.space.change("f6", ["name": "another"])
    try await desk.hear()
    try same(try desk.folder.outbox.binned(), ["d", "f", "h"], "nothing of it has come back")
    try same(try await desk.remove(["h"], .erase), [.removed])
    try same(try desk.folder.outbox.binned(), ["d", "f"])
  }
  test("a folder in the trash of this Mac has everything in it still") { place in
    let rows = [row("d", "folder"), row("f", in: "d"), row("g", in: "d"), row("h", in: "d")]
    let desk = try await Desk(place, rows + files(200))
    desk.space.change("h", ["state": "trashed"])
    try await desk.hear()
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    for id in ["f", "d"] {
      try await desk.remove([id])
      try await desk.settle()
      _ = try await desk.folder.remove(id, named: id, .trash, base: nil)
    }
    desk.space.change("g", ["name": "new"])
    desk.space.change("h", ["name": "new"])
    try await desk.hear()
    let news = try desk.folder.news(since: anchor.text, english)
    try same(news?.changed.map(\.item.id).sorted(), ["d", "f", "g"])
    try same(news?.gone, ["h"], "somebody else had thrown it away")
    let inside = try await desk.folder.list(.folder("d"), after: "", english).faces
    try same(inside.map(\.item.id), ["g"])
    try same(try await desk.folder.list(.trash, after: "", english).faces.map(\.item.id), ["d", "f"])
  }
  test("what Soty has erased stays in the trash of this Mac until the person empties it") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("g", in: "d")] + files(9))
    for id in ["d", "f0"] { try await desk.throwAway(id) }
    try await desk.hear()
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    // The files of a folder may go before the folder.
    for ids in [["g"], ["d", "f0", "f1"]] {
      for id in ids { desk.space.erase(id) }
      try await desk.hear()
      try same(try desk.folder.news(since: anchor.text, english)?.gone, ids == ["g"] ? [] : ["f1"])
      try same(try await desk.folder.list(.trash, after: "", english).faces.map(\.item.id), ["d", "f0"])
    }
    let face = try await desk.folder.face(of: "f0", english)
    try same(face?.nameInBin, "f0 08.00.00")
    try same(face.map { Face.isFromTrash($0.version) }, true)
    // Nobody can say what lay in the folder, and an empty list or a «no» would take it away.
    let trouble = try await failure { _ = try await desk.folder.face(of: "g", english) }
    try same(trouble as? SpaceFolder.Trouble, .waits)
    let error = try await failure { _ = try await desk.folder.list(.folder("d"), after: "", english) }
    try same(error as? SpaceFolder.Trouble, .waits)
    try same(try await desk.folder.face(of: "f1", english), nil)
    _ = try await desk.folder.remove("f0", named: "f0", .erase, base: nil, fromTrash: true)
    try same(try await desk.folder.list(.trash, after: "", english).faces.map(\.item.id), ["d"])
    try same(try await desk.folder.face(of: "f0", english), nil)
  }
  test("what was brought back in Soty and erased later does not stay in the trash of this Mac") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("g", in: "d"), row("k", "folder"), row("f0", in: "k"), row("f1")])
    for id in ["d", "f0", "f1"] { try await desk.throwAway(id) }
    try await desk.hear()
    // In the browser, and not on this Mac.
    for id in ["d", "f0"] { desk.space.change(id, ["state": "active"]) }
    try await desk.hear()
    try same(try await desk.folder.list(.trash, after: "", english).faces.map(\.item.id), ["f1"])
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    for id in ["g", "d", "f0"] { desk.space.erase(id) }
    try await desk.hear()
    try same(try desk.folder.news(since: anchor.text, english)?.gone.sorted(), ["d", "f0", "g"])
    for id in ["d", "f0", "g"] { try same(try await desk.folder.face(of: id, english), nil, id) }
    try same(try await desk.folder.list(.trash, after: "", english).faces.map(\.item.id), ["f1"])
    try same(try desk.folder.outbox.binned(), ["f1"])
  }
  test("a list of a new history takes nothing from the disk") { place in
    let desk = try await Desk(place, files(2))
    let old = Anchor(epoch: otherEpoch, seq: 0, pins: 0).text
    let error = try await failure { _ = try await desk.folder.changes(since: old, english) }
    try same(error as? Journal.OtherHistory, Journal.OtherHistory(epoch: epoch))
    try same(try desk.folder.explain(error, at: "root", ""), .trouble(.unreachable))
    try same(try desk.folder.board.state().connection, .otherHistory)
  }
  test("before the first change the person has seen the list") { place in
    let desk = try await Desk(place, files(3), isDeaf: true)
    try same(try desk.folder.anchor(), nil)
    try same(try await desk.folder.list(.folder(nil), after: "", english).faces.count, 3)
    guard let now = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    try check(now.seq > 0)
    try same(try desk.folder.mirror.told, now.seq)
    desk.space.change("f1", ["name": "new"])
    _ = try await desk.folder.refresh()
    _ = try await desk.folder.list(.trash, after: "", english)
    try same(try desk.folder.mirror.told, now.seq, "a change they have not seen")
  }
  test("a folder that is gone is not an empty one") { place in
    let desk = try await Desk(place, [row("d", "folder")])
    try same(try await desk.folder.list(.folder("d"), after: "", english).faces.count, 0)
    desk.space.change("d", ["state": "trashed"])
    try await desk.hear()
    let error = try await failure { _ = try await desk.folder.list(.folder("d"), after: "", english) }
    try same(error as? SpaceFolder.Ending, .gone)
  }
  test("the system hears what is known here without a connection, and nothing without a pass") { place in
    let desk = try await Desk(place, files(3))
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    desk.space.change("f0", ["name": "new"])
    try same(try await desk.folder.changes(since: anchor.text, english)?.changed.map(\.item.id), ["f0"])
    desk.space.lose = { _, _ in .request }
    try desk.folder.outbox.pin(["f1"], keep: true)
    try same(try await desk.folder.changes(since: anchor.text, english)?.changed.map(\.item.id), ["f0", "f1"])
    desk.space.lose = { _, _ in nil }
    desk.space.instead["/changes"] = [.refused(401, "UNAUTHORIZED")]
    _ = try await failure { _ = try await desk.folder.changes(since: anchor.text, english) }
  }
  test("who may not delete sees it at every file, and not at what they have just brought") { place in
    let hour = Int(start.addingTimeInterval(3600).timeIntervalSince1970 * 1000)
    var mine = row("f0")
    mine["mayTrashUntil"] = hour
    let desk = try await Desk(place, [mine, row("f1")])
    func may() async throws -> [Bool?] {
      var faces: [Bool?] = []
      for id in ["f0", "f1"] { faces.append(try await desk.folder.face(of: id, english)?.mayGo) }
      return faces
    }
    try same(try await may(), [true, true])
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    let before = try await desk.folder.face(of: "f1", english)
    try desk.folder.mirror.note(mayDelete: false)
    try same(try await may(), [true, false])
    let after = try await desk.folder.face(of: "f1", english)
    try check(after?.version != before?.version, "the system must see that it is another")
    try same(try desk.folder.news(since: anchor.text, english), nil, "it is shown at every file")
    desk.clock.now.addTimeInterval(3600)
    try same(try await may(), [false, false])
  }
  test("what lies on this disk is found in the folders that are chosen") { place in
    let rows = [row("d", "folder"), row("e", in: "d", "folder"), row("x", in: "e"), row("y", in: "d"), row("z")]
    let desk = try await Desk(place, rows)
    for id in ["x", "z"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try same(try desk.folder.onDisk(in: ["d"]), ["x"])
    try same(try desk.folder.onDisk(in: ["y", "z"]), ["z"])
  }
  test("the pages of the news do not stand inside one change") { place in
    let desk = try await Desk(place, files(5) + [row("c", "catalog")])
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    desk.space.change("f4", ["name": "new"])
    desk.space.catalogs = ["c": ["f0", "f1", "f2"]]
    desk.space.change("c", [:])
    try await desk.hear()
    guard let one = try desk.folder.news(since: anchor.text, english, limit: 2) else {
      throw Broken(description: "no news")
    }
    try same(one.changed.map(\.item.id), ["f4"])
    try check(one.isMore)
    let two = try desk.folder.news(since: one.next.text, english, limit: 2)
    try same(two?.changed.map(\.item.id).sorted(), ["c", "f0", "f1", "f2"])
    try same(two?.isMore, false)
    try same(two?.next, try desk.folder.anchor())
    try same(try desk.folder.news(since: anchor.text, english)?.changed.count, 5)
  }
  test("from an anchor nobody knows everything is read anew") { place in
    let desk = try await Desk(place, files(2))
    guard let now = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    let strange = [
      "", "x", "\(epoch):x:0:1", "\(epoch):\(now.seq):0", Anchor(epoch: otherEpoch, seq: now.seq, pins: 0).text,
      Anchor(epoch: epoch, seq: now.seq + 1, pins: 0).text, Anchor(epoch: epoch, seq: now.seq - 1, pins: 0).text
    ]
    for text in strange { try same(try desk.folder.news(since: text, english), nil, text) }
    try same(try desk.folder.news(since: now.text, english), News(next: now, isMore: false))
  }
  test("what is chosen on this computer is news for this computer") { place in
    let desk = try await Desk(place, files(3))
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    let before = try await desk.folder.face(of: "f1", english)
    try desk.folder.outbox.pin(["f1"], keep: true)
    let news = try desk.folder.news(since: anchor.text, english)
    try same(news?.changed.map(\.item.id), ["f1"])
    try same(news?.changed.first?.keep, true)
    try check(news?.changed.first?.version != before?.version)
    try same(try desk.folder.news(since: news?.next.text ?? "", english)?.changed, [])
    try same(desk.space.count("/items/update"), 0)
    try desk.folder.outbox.pin(["f1"], keep: false)
    try same(try desk.folder.news(since: news?.next.text ?? "", english)?.changed.map(\.keep), [false])
  }
  test("a choice for a folder holds for everything in it") { place in
    let rows = [row("d", "folder"), row("e", in: "d", "folder"), row("x", in: "e"), row("y", in: "e"), row("z")]
    let desk = try await Desk(place, rows)
    for id in ["x", "z"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    func keeps(_ ids: [String]) async throws -> [Bool?] {
      var all: [Bool?] = []
      for id in ids { all.append(try await desk.folder.face(of: id, english)?.keep) }
      return all
    }
    try desk.folder.keep(["y"], true)
    try same(try await keeps(["d", "e", "x", "y"]), [nil, nil, nil, true])
    guard let anchor = try desk.folder.anchor() else { throw Broken(description: "no anchor") }
    let before = try await desk.folder.face(of: "x", english)
    try desk.folder.keep(["d"], false)
    try same(try await keeps(["d", "e", "x", "y", "z"]), [false, false, false, false, nil])
    let news = try desk.folder.news(since: anchor.text, english)?.changed
    try same(news?.map(\.item.id), ["d", "x", "y"], "the badge of what lies on this disk")
    try check(news?.first { $0.item.id == "x" }?.version != before?.version)
  }
  test("after a «not» only what the space can bring again goes from this disk") { place in
    let rows = [row("d", "folder"), row("e", in: "d", "folder"), row("x", in: "e"), row("y", in: "e"), row("z")]
    let desk = try await Desk(place, rows + [row("k", in: "d")])
    for id in ["k", "x", "y", "z"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try desk.folder.keep(["d"], false)
    try same(try await desk.folder.toLetGo(in: ["d"]), ["k", "x", "y"])
    try desk.folder.keep(["k"], true)
    try same(try await desk.folder.toLetGo(in: ["d"]), ["x", "y"], "chosen anew")
    // Nobody on this Mac has heard it, and what lies here is the last copy.
    desk.space.erase("y")
    try same(try await desk.folder.toLetGo(in: ["d", "y"]), ["x"])
    for id in ["y", "nobody"] { try check(try !desk.folder.mayLetGo(id), id) }
    desk.space.lose = { _, _ in .request }
    try same(try await desk.folder.toLetGo(in: ["d"]), [], "it may have been erased since the last answer")
    desk.space.lose = { _, _ in nil }
    try same(try await desk.folder.toLetGo(in: ["d"]), ["x"])
    desk.space.epoch = otherEpoch
    try same(try await desk.folder.toLetGo(in: ["d"]), [])
  }
  test("a large folder comes in pages") { place in
    let desk = try await Desk(place, files(SpaceFolder.page + 1))
    let one = try desk.folder.children(of: "root", after: "", english)
    try same(one.faces.count, SpaceFolder.page)
    let two = try desk.folder.children(of: "root", after: one.next ?? "", english)
    try same(two.faces.count, 1)
    try same(two.next, nil)
    try check(!one.faces.contains(two.faces[0]))
  }
  test("what lies on this disk is kept up to date") { place in
    let desk = try await Desk(place, files(4))
    for id in ["f0", "f1"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    desk.space.change("f1", ["state": "trashed"])
    try await desk.hear()
    try same(try desk.folder.workingSet(after: "", english).faces.map(\.item.id), ["f0"])
  }
  test("a file the list does not have yet is asked about") { place in
    let desk = try await Desk(place, files(1))
    desk.space.change("new", ["name": "new.mp4"])
    try same(try await desk.folder.face(of: "new", english)?.item.name, "new.mp4")
    try same(try await desk.folder.face(of: "nobody", english), nil)
  }
}

// The bell ---------------------------------------------------------------------------------------------

private final class Ear {
  var heard: [String] = []
  var bell: Bell?
  var onSleep: (Int) -> Void = { _ in }
  var onRing: (Int) async -> Void = { _ in }
  private var slept = 0
  private var rung = 0

  init() {
    bell = Bell(
      sleep: { [unowned self] seconds in
        self.heard.append(seconds == Bell.again ? "again" : "sleep")
        self.slept += 1
        self.onSleep(self.slept)
      },
      ring: { [unowned self] in
        self.heard.append("ring")
        self.rung += 1
        await self.onRing(self.rung)
      })
  }
}

/// Its sleep ends when the clock of the test has come so far.
private final class Walker {
  private let lock = NSLock()
  private var hands = start
  private var walks = 0
  private var isTold = 0
  var now: Date { lock.withLock { hands } }
  var walked: Int { lock.withLock { walks } }
  var told: Int { lock.withLock { isTold } }
  func pass(_ seconds: TimeInterval) { lock.withLock { hands += seconds } }
  /// What each round says, and then nothing.
  var says: [(Walker) throws -> SpaceFolder.Settled] = []
  private(set) var round: Round!

  init() {
    round = Round(
      clock: { [self] in self.now },
      sleep: { [self] seconds in
        let end = self.now + seconds
        while self.now < end { try await Task.sleep(nanoseconds: 500_000) }
      },
      news: { [self] in self.lock.withLock { self.isTold += 1 } },
      walk: { [self] in
        let n = self.lock.withLock { () -> Int in
          self.walks += 1
          return self.walks
        }
        return n <= self.says.count ? try self.says[n - 1](self) : .init()
      })
  }
  func walked(_ n: Int, line: Int = #line) async throws {
    for _ in 0..<2000 where walked < n { try await Task.sleep(nanoseconds: 1_000_000) }
    // One more than there should be needs a moment to show itself.
    try await Task.sleep(nanoseconds: 20_000_000)
    try same(walked, n, line: line)
  }
}

private func bellTests() {
  test("a round is made at the earliest time that was named") { _ in
    let walker = Walker()
    walker.says = [{ .init(isNews: true, again: $0.now + 5) }]
    for seconds in [60.0, 3, 10] { walker.round.call(at: start + seconds) }
    walker.pass(2.9)
    try await walker.walked(0)
    walker.pass(0.2)
    try await walker.walked(1)
    try same(walker.told, 1)
    walker.pass(5.1)
    try await walker.walked(2)
    walker.pass(100)
    try await walker.walked(2)
    try same(walker.told, 1, "there was nothing new")
  }
  test("after the end there are no rounds") { _ in
    let walker = Walker()
    walker.round.call(at: start + 1)
    walker.round.stop()
    walker.round.call(at: start)
    walker.pass(2)
    try await walker.walked(0)
  }
  test("who asks while a round is made gets the next one") { _ in
    let walker = Walker()
    walker.says = [
      { walker in
        walker.round.call(at: walker.now)
        return .init()
      }
    ]
    walker.round.call(at: start)
    try await walker.walked(2)
  }
  test("a round that failed is made again after a minute, and none without a pause") { _ in
    let walker = Walker()
    walker.says = [{ _ in throw Broken(description: "no room on the disk") }, { _ in .init(again: .distantPast) }]
    walker.round.call(at: start)
    try await walker.walked(1)
    walker.pass(Round.patience + 0.1)
    try await walker.walked(2)
    walker.pass(Round.pause + 0.1)
    try await walker.walked(3)
  }
  test("the system is told when it asks nothing, and once more") { _ in
    let ear = Ear()
    ear.bell?.begins()
    ear.bell?.begins()
    ear.onSleep = { n in if n <= 2 { ear.bell?.ends() } }
    await ear.bell?.call()
    try same(ear.heard, ["sleep", "sleep", "ring", "again", "ring"])
  }
  test("a call that never ends does not keep the bell quiet") { _ in
    let ear = Ear()
    ear.bell?.begins()
    await ear.bell?.call()
    let waited = ear.heard.prefix { $0 == "sleep" }.count
    try check((99...101).contains(waited), "\(waited)")
    try same(Array(ear.heard.dropFirst(waited)), ["ring", "again", "ring"])
  }
  test("who asks while it rings is heard") { _ in
    let ear = Ear()
    ear.onRing = { n in
      if n == 1 {
        await ear.bell?.call()
        await ear.bell?.call()
      }
    }
    await ear.bell?.call()
    try same(ear.heard, ["ring", "again", "ring", "ring", "again", "ring"])
    await ear.bell?.call()
    try same(ear.heard.count, 9, "it can ring again")
  }
}

// Bytes ------------------------------------------------------------------------------------------------

private func loadTests() {
  /// What is brought, and how many addresses it took.
  func bring(_ place: Place, _ storage: Storage, _ text: String = "whole") async throws -> (String, Int) {
    let clock = Clock()
    var addresses = 0
    let file = try await Download(folder: place.folder, loader: storage, sleep: { clock.sleep($0) }).bring(
      "f", version: place.content(text).id,
      address: {
        addresses += 1
        return URL(string: "https://storage.test/\(addresses)")!
      }, progress: { _ in })
    return (try String(contentsOf: file, encoding: .utf8), addresses)
  }
  test("a download goes on where the line was cut") { place in
    let storage = Storage([
      { _, file in
        _ = try Storage.add("who", to: file)
        throw URLError(.networkConnectionLost)
      }, { _, file in try Storage.add("le", to: file) }
    ])
    let (text, _) = try await bring(place, storage)
    try same(text, "whole")
    try same(storage.ranges, [nil, "bytes=3-"])
    try check(try !place.names().contains { $0.hasSuffix(".part") })
  }
  test("a piece of another version is not gone on with") { place in
    let cut = Storage(
      Array(
        repeating: { _, file in
          _ = try Storage.add("o", to: file)
          throw URLError(.networkConnectionLost)
        }, count: Download.attempts))
    _ = try await failure { _ = try await bring(place, cut, "old one") }
    let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
    let (text, _) = try await bring(place, storage)
    try same(text, "whole")
    try same(storage.ranges, [nil])
  }
  test("a content that is not the one asked for is not taken") { place in
    let storage = Storage([
      { _, file in try Storage.add("wrong", to: file) }, { _, file in try Storage.add("whole", to: file) }
    ])
    let (text, _) = try await bring(place, storage)
    try same(text, "whole")
    try same(storage.ranges, [nil, nil], "and nothing of it is kept")
    let never = Storage(Array(repeating: { _, file in try Storage.add("wrong", to: file) }, count: Download.attempts))
    _ = try await failure { _ = try await bring(place, never) }
    try same(never.asked.count, Download.attempts)
  }
  test("a download that has everything already is done") { place in
    let storage = Storage([
      { _, file in
        _ = try Storage.add("whole", to: file)
        throw URLError(.networkConnectionLost)
      }, { _, _ in 416 }
    ])
    let (text, _) = try await bring(place, storage)
    try same(text, "whole")
    try same(storage.ranges, [nil, "bytes=5-"])
  }
  test("an address that has run out is asked for again") { place in
    let storage = Storage([{ _, _ in 403 }, { _, file in try Storage.add("whole", to: file) }])
    let (text, addresses) = try await bring(place, storage)
    try same(text, "whole")
    try same(addresses, 2)
    try same(storage.asked.map { $0.url?.lastPathComponent }, ["1", "2"])
  }
  test("a file that is gone is not asked for four times") { place in
    for (refusal, wanted) in [(Refusal(status: 404, code: "GONE"), 1), (Refusal(status: 503, code: nil), 4)] {
      var asked = 0
      let error = try await failure {
        _ = try await Download(folder: place.folder, loader: Storage([]), sleep: { _ in }).bring(
          "f", version: "v",
          address: {
            asked += 1
            throw refusal
          }, progress: { _ in })
      }
      try same(error as? Refusal, refusal)
      try same(asked, wanted)
    }
  }
  test("pieces nobody asks about go after a week") { place in
    for (name, age) in [("old.part", 8 * day), ("new.part", 6 * day)] {
      try Data("x".utf8).write(to: place.file(name))
      try FileManager.default.setAttributes(
        [.modificationDate: start.addingTimeInterval(-age)], ofItemAtPath: place.file(name).path)
    }
    Download(folder: place.folder, loader: Storage([]), sleep: { _ in }).sweep(now: start)
    try same(try place.names(), ["new.part"])
  }
  test("only the content itself is written to the disk") { place in
    let file = place.file("f.part")
    func load(_ head: String, _ body: String, over old: String) async throws -> (Int, String) {
      try Data(old.utf8).write(to: file)
      let server = try Loopback { _ in "HTTP/1.1 \(head)\r\nConnection: close\r\n\r\n\(body)" }
      let request = URLRequest(url: URL(string: "http://127.0.0.1:\(server.port)/f")!)
      let status = try await WebLoader().load(request, into: file, progress: { _ in })
      return (status, try String(contentsOf: file, encoding: .utf8))
    }
    let anew = try await load("200 OK\r\nContent-Length: 5", "whole", over: "old and long")
    try same(anew.0, 200)
    try same(anew.1, "whole")
    let more = try await load("206 Partial Content\r\nContent-Length: 3", "ole", over: "wh")
    try same(more.0, 206)
    try same(more.1, "whole")
    let none = try await load("404 Not Found\r\nContent-Length: 5", "error", over: "wh")
    try same(none.0, 404)
    try same(none.1, "wh")
    _ = try await failure { _ = try await load("206 Partial Content\r\nContent-Length: 9", "ole", over: "wh") }
    try check(try String(contentsOf: file, encoding: .utf8).hasPrefix("wh"), "what was there stays")
  }
}
