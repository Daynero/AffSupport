import Foundation

private func write(_ text: String, _ file: URL) throws {
  try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(text.utf8).write(to: file)
}
private func read(_ file: URL) -> String? { try? String(contentsOf: file, encoding: .utf8) }
private func mode(_ file: URL) -> Int? {
  (try? FileManager.default.attributesOfItem(atPath: file.path))?[.posixPermissions] as? Int
}

/// All that a board can say; `Examples/app.json` has the same in the words of the page.
private let fullBoard: FolderBoard = {
  let (item, other) = ("cccccccc-0000-4000-8000-000000000001", "cccccccc-0000-4000-8000-000000000002")
  let since = 1_800_000_000_000
  return FolderBoard(
    folders: [
      .init(
        team: studio, person: anna, name: "Студія", phase: .on, listed: 12, total: 12, connection: "good",
        down: false, since: since,
        unsent: 3, problems: 1,
        files: [
          .init(id: "own-1", name: "a.mp4", fraction: nil, problem: "QUOTA"),
          .init(id: "own-2", name: "b.mp4", fraction: 0.5, problem: nil)
        ],
        storage: .init(
          used: 5000, kept: 2000, free: 90000, space: 40000, limit: "50", whole: true,
          refused: .init(need: 40000, free: 30000)),
        power: true,
        questions: [
          .init(group: "g1", files: 190, until: since + 604_800_000, folder: "Червень", catalogs: 2),
          .init(group: "g2", files: 60, until: nil, folder: nil, catalogs: 0)
        ],
        notices: [
          .init(
            kind: "returned", number: 3,
            entries: [
              .init(item: item, name: "c.mp4", reason: "inUse", names: ["Каталог"], newItem: nil, newName: nil)
            ]),
          .init(
            kind: "replaced", number: 1,
            entries: [
              .init(item: item, name: "d.mp4", reason: "catalog", names: [], newItem: other, newName: "d 2.mp4")
            ])
        ]),
      .init(
        team: archive, person: anna, name: "Архів", phase: .connecting, why: "other-person", listed: 0, total: nil, connection: "offline",
        down: true, since: since, unsent: 0, problems: 0, files: [], storage: .init(), power: false, questions: [], notices: [])
    ],
    aside: [.init(team: archive, person: anna, files: 4)],
    gone: [.init(team: archive, person: anna, why: "other-person", safe: true)],
    failed: .init(team: archive, person: anna, why: .noRoom))
}()

func asideTests() {
  test("what the space does not have is found, and what it has is not") { place in
    let ground = place.file("ground")
    func synced(_ id: String, _ text: String, in parent: String = "root", name: String? = nil) throws -> Fields {
      row(id, in: parent, name: name, contentV: try place.content(text).id).merging(["size": text.utf8.count]) { $1 }
    }
    let mirror = try place.mirror([
      try synced("same.txt", "one"), try synced("edited.txt", "two"), row("sub", "folder"),
      try synced("deep.txt", "three", in: "sub"), row("sheet", "catalog", name: "Таблиця"),
      row("other", "catalog", name: "Інша"),
      try synced("far.txt", "away"), try synced("sly.txt", "four")
    ])
    for (name, text) in [
      ("same.txt", "one"), ("edited.txt", "TWO"), ("sub/deep.txt", "three"), ("sub/new.txt", "new"), ("Mine.app/run", "x"),
      ("far.txt", ""), ("sly.txt", "FOUR"), (".DS_Store", "x"), (".Trash/old.txt", "x"),
      ("Таблиця.sotycatalog", "https://soty.test/team/1?updater=1&catalog=sheet\n"), ("Інша.sotycatalog", "x"),
      ("unknown/a.txt", "a")
    ] { try write(text, ground.appendingPathComponent(name)) }
    try FileManager.default.createSymbolicLink(
      at: ground.appendingPathComponent("link"), withDestinationURL: ground.appendingPathComponent("same.txt"))
    func found(_ suspects: Set<String>?) throws -> [String] {
      let aside = FolderAside(
        mirror: mirror, outbox: try place.outbox(), suspects: suspects, isHere: { $0.lastPathComponent != "far.txt" })
      return try aside.find(in: ground).map { $0.path.joined(separator: "/") }.sorted()
    }
    let new = ["Mine.app/run", "link", "sub/new.txt", "unknown/a.txt", "Інша.sotycatalog"]
    let changed = ["edited.txt", "sly.txt"]
    let all = (new + changed).sorted()
    try same(try found(nil), all, "nobody knows anything, and all is read")
    try same(try found(["edited.txt", "sly.txt"]), all)
    // It came from the space, has the size it had there, and nobody has said anything about it: a space of a
    // terabyte is not read for nothing.
    let sly = try mirror.item("sly.txt")?.contentV
    try place.outbox().setBase(of: "sly.txt", to: sly)
    try same(try found([]), all.filter { $0 != "sly.txt" })
    try same(try found(["sly.txt"]), all)
  }
  test("what was thrown away here is found when the space may not have it") { place in
    let ground = place.file("ground")
    func thrown(_ id: String, _ text: String, in parent: String = "root", state: String = "trashed") throws -> Fields {
      row(id, in: parent, state: state, contentV: try place.content(text).id).merging(["size": text.utf8.count]) { $1 }
    }
    let mirror = try place.mirror([
      try thrown("still.txt", "one"), try thrown("other.txt", "two"), try thrown("behind.txt", "last"),
      row("dir", "folder", state: "trashed"), try thrown("in.txt", "three", in: "dir", state: "active"),
      try thrown("asked.txt", "five", state: "active"),
      row("old", "folder", state: "trashed"), try thrown("a.txt", "a", in: "old", state: "active")
    ])
    let outbox = try place.outbox()
    for id in ["still.txt", "other.txt", "behind.txt", "dir", "old", "asked.txt"] { try outbox.bin(try mirror.item(id)!, as: id) }
    // Two files of one name have come to the trash. Of what Soty has erased there is no row but this one.
    try outbox.bin(try mirror.item("still.txt")!, as: "still 2.txt")
    for id in ["gone.txt", "far.txt"] {
      var lost = try mirror.item("still.txt")!
      lost.id = id
      try outbox.bin(lost, as: id)
    }
    // The folder is erased, and its file is not yet.
    let seq = try mirror.cursor!
    try same(try mirror.apply(epoch: epoch, prev: seq, seq: seq + 1, items: try rows([gone("old", seq: seq + 1)])), .applied)
    try outbox.fallsBehind("behind.txt")
    // It has the size that it had in the space, and nobody has said anything about it.
    try outbox.setBase(of: "other.txt", to: try mirror.item("other.txt")?.contentV)
    for (name, text) in [
      ("still 2.txt", "one"), ("other.txt", "TWO"), ("behind.txt", "last"), ("dir/in.txt", "three"), ("dir/new.txt", "x"),
      ("asked.txt", "five"), ("gone.txt", "one"), ("far.txt", ""), ("old/a.txt", "a"), ("never.txt", "n"), (".DS_Store", "x")
    ] { try write(text, ground.appendingPathComponent(".Trash/\(name)")) }
    func found(_ mirror: Mirror?, isListNew: Bool = true) throws -> [String]? {
      let aside = FolderAside(
        mirror: mirror, outbox: mirror == nil ? nil : outbox, suspects: [],
        isHere: { $0.lastPathComponent != "far.txt" }, isListNew: isListNew)
      try same(try aside.find(in: ground), [], "the trash is not the folder")
      return try aside.findThrown(in: ground, as: "Bin")?.map { $0.path.joined(separator: "/") }.sorted()
    }
    let lost = ["Bin/behind.txt", "Bin/dir/new.txt", "Bin/gone.txt", "Bin/never.txt", "Bin/old/a.txt", "Bin/other.txt"]
    try same(try found(mirror), lost)
    // It may have been erased since.
    try same(try found(mirror, isListNew: false), (lost + ["Bin/dir/in.txt", "Bin/still 2.txt"]).sorted())
    try same(try found(nil), (lost + ["Bin/asked.txt", "Bin/dir/in.txt", "Bin/still 2.txt"]).sorted())
    let trash = ground.appendingPathComponent(".Trash")
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: trash.path)
    try same(try found(mirror), nil, "nobody may look at it")
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: trash.path)
    try FileManager.default.removeItem(at: trash)
    try same(try found(mirror), [], "there is none")
  }
  test("a copy is compared to the last byte, and a second attempt saves nothing twice") { place in
    let (ground, aside) = (place.file("ground"), place.file("aside"))
    let file = ground.appendingPathComponent("sub/a.txt")
    try write("one", file)
    let found = [FolderAside.Found(file: file, path: ["sub", "a.txt"])]
    try FolderAside.save(found, into: aside)
    try FolderAside.save(found, into: aside)
    try same(FolderAside.count(in: aside), 1)
    try same(read(aside.appendingPathComponent("sub/a.txt")), "one")
    // It has changed between the two, and the older one stays too.
    try write("other", file)
    try FolderAside.save(found, into: aside)
    try FolderAside.save(found, into: aside)
    try same(FolderAside.count(in: aside), 2)
    try same(read(aside.appendingPathComponent("sub/a.txt")), "one")
    try same(read(aside.appendingPathComponent("sub/a 2.txt")), "other")
    try same(FolderAside.isSame(file, aside.appendingPathComponent("sub/a.txt")), false)
    try write("", file)
    try same(FolderAside.isSame(file, aside.appendingPathComponent("sub/a 2.txt")), false, "an empty one is another one")
    try write("x", aside.appendingPathComponent("Чому ці файли тут.txt"))
    try same(FolderAside.count(in: aside), 2, "the note is not a file of the person")
  }
  test("a copy that came out wrong is no copy") { place in
    let (ground, aside) = (place.file("ground"), place.file("aside"))
    try write("whole", ground.appendingPathComponent("a.txt"))
    let found = [FolderAside.Found(file: ground.appendingPathComponent("a.txt"), path: ["a.txt"])]
    let error = try await failure {
      try FolderAside.save(found, into: aside) { _, half in try Data("who".utf8).write(to: half) }
    }
    try same(error as? FolderAside.Unfinished, .init(isRoom: false))
    try same(try FileManager.default.contentsOfDirectory(atPath: aside.path), [], "and it is not left there")
    let full = try await failure {
      try FolderAside.save(found, into: aside) { _, _ in throw CocoaError(.fileWriteOutOfSpace) }
    }
    try same(full as? FolderAside.Unfinished, .init(isRoom: true))
  }
  test("one file that cannot be copied holds the folder, and the others are saved") { place in
    let (ground, aside) = (place.file("ground"), place.file("aside"))
    try write("a", ground.appendingPathComponent("a.txt"))
    try write("z", ground.appendingPathComponent("z.txt"))
    let locked = ground.appendingPathComponent("b.txt")
    try write("b", locked)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: locked.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: locked.path) }
    let found = ["a.txt", "b.txt", "gone.txt", "z.txt"].map {
      FolderAside.Found(file: ground.appendingPathComponent($0), path: [$0])
    }
    let error = try await failure { try FolderAside.save(found, into: aside) }
    try same(error as? FolderAside.Unfinished, .init(isRoom: false))
    try same(FolderAside.count(in: aside), 2)
    try FolderAside.save(found.filter { $0.path != ["b.txt"] }, into: aside)
  }
  test("the note says why, and where macOS has a copy") { _ in
    let words = FolderWords(.uk)
    let all: [FolderRecord.Farewell] = [.turnedOff, .signedOut, .otherPerson, .rightLost, .otherHistory]
    let notes = all.map { words.noteText($0, space: "Студія", kept: nil) }
    try same(Set(notes).count, all.count)
    try check(notes.allSatisfy { $0.contains("Студія") && $0.contains("ніколи не видаляє") })
    let kept = URL(fileURLWithPath: "/copy")
    try check(words.noteText(.turnedOff, space: "Студія", kept: kept).contains("/copy"))
    // Only the note lies in the folder then, and it must not say that the files are beside it.
    let whole = words.noteText(.otherHistory, space: "Студія", kept: kept, isAll: true, isByMac: true)
    try check(whole.contains("/copy") && whole.contains("відновили з копії") && !whole.contains("Тут лежить"), whole)
    try same(words.notSent(3), "3 файли не надіслано, вони на цьому Mac")
    try same(words.notSent(21), "21 файл не надіслано, він на цьому Mac")
    try same(FolderWords(.en).notSent(1), "1 file not sent, it is on this Mac")
    try same(FolderWords(.en).notSent(21), "21 files not sent, they are on this Mac")
    try same(words.notSent(1, thrown: 1), "1 файл з кошика відкладено на цьому Mac")
    try same(words.notSent(3, thrown: 1), "3 файли відкладено на цьому Mac")
    let mixed = words.noteText(.turnedOff, space: "Студія", kept: nil, isThrown: true)
    try check(mixed.contains("не встигли надіслатися") && mixed.contains("„З кошика“"), mixed)
  }
  test("a secret waits an hour for the server's yes and is used once") { place in
    let cupboard = FolderCupboard(group: place.file("group"), hostHash: host)
    let domain = Home.domain()
    let first = try cupboard.prepare(domain, isFresh: false, now: start)
    try same(try cupboard.prepare(domain, isFresh: false, now: start.addingTimeInterval(60)), first)
    let second = try cupboard.prepare(domain, isFresh: true, now: start.addingTimeInterval(60))
    try check(second != first)
    let late = start.addingTimeInterval(60 + FolderCupboard.patience)
    let error = try await failure { try cupboard.use(domain, until: late, now: late) }
    try same(error as? FolderReply.Refused, .notFound)
    try same(try cupboard.passes(domain)?.token(), nil)
    try cupboard.use(domain, until: late, now: start.addingTimeInterval(61))
    try same(try cupboard.passes(domain)?.token()?.hash, second)
    let live = cupboard.shelf(domain)!.folder.appendingPathComponent("pass.json")
    try same(mode(live), 0o600)
    _ = try await failure { try cupboard.use(domain, until: late, now: start.addingTimeInterval(62)) }
    try same(try cupboard.passes(domain)?.token()?.hash, second, "the one in use stays")
    _ = try cupboard.prepare(domain, isFresh: false, now: start)
    cupboard.drop(person: boris)
    try same(try FileManager.default.contentsOfDirectory(atPath: place.file("group/Prepared").path), [domain])
    cupboard.sweep(now: late)
    try same(try FileManager.default.contentsOfDirectory(atPath: place.file("group/Prepared").path), [])
  }
  test("the app and the agent say the same thing in the same words") { place in
    let said = fields(try Data(contentsOf: examplesFolder.appendingPathComponent("app.json")))
    let box = try FolderMailbox(folder: place.file("box"))
    // Nothing the agent says may be lost on the way: whatever is not read is not here afterwards.
    for ask in said["asks"] as? [Fields] ?? [] {
      let whole = ask.merging(["id": UUID().uuidString.lowercased(), "at": start.timeIntervalSince1970 * 1000]) { $1 }
      try JSONSerialization.data(withJSONObject: whole).write(to: place.file("box/asks/one.json"))
      let taken = box.take(now: start)
      try same(taken.count, 1, "\(ask)")
      try same(fields(try JSONEncoder().encode(taken[0])) as NSDictionary, whole as NSDictionary)
    }
    try same((said["asks"] as? [Fields])?.count, 19)
    let ask = FolderAsk(id: "one", at: 0, action: .stay, person: anna)
    let pass = FolderReply.Hashes(
      installation: "dddddddd-0000-4000-8000-000000000001", hostHash: host, tokenHash: String(repeating: "b", count: 64))
    let refused: [FolderReply.Refused] = [.invalid, .notFound, .connected, .failed]
    let replies = try ([FolderReply(), FolderReply(pass: pass)] + refused.map { FolderReply(error: $0) }).map {
      try box.answer($0, to: ask)
      return fields(try Data(contentsOf: place.file("box/answers/one.json")))
    }
    try same(replies as NSArray, said["replies"] as? NSArray ?? [])
    try box.publish(fullBoard)
    let board = fields(try Data(contentsOf: place.file("box/board.json")))
    try same(board as NSDictionary, said["board"] as? NSDictionary ?? [:])
  }
  test("an ask is given out once, in its order, and an old one never") { place in
    let box = try FolderMailbox(folder: place.file("box"))
    func put(_ id: String, _ seconds: TimeInterval, _ extra: Fields = [:]) throws {
      let at = start.addingTimeInterval(seconds).timeIntervalSince1970 * 1000
      let ask: Fields = ["id": id, "at": at, "action": "keep-whole", "person": anna, "team": studio, "on": true]
      try JSONSerialization.data(withJSONObject: ask.merging(extra) { $1 })
        .write(to: place.file("box/asks/\(id).json"))
    }
    let ids = (1...4).map { "0000000\($0)-0000-4000-8000-000000000000" }
    try put(ids[0], 0)
    try put(ids[1], -1)
    try put(ids[2], -11)
    try put(ids[3], 0, ["action": "dance"])
    try Data("{".utf8).write(to: place.file("box/asks/half.json"))
    let taken = box.take(now: start)
    try same(taken.map(\.id), [ids[1], ids[0]])
    try same(taken[0].action, .keepWhole)
    try same(taken[0].on, true)
    try same(box.take(now: start), [])
    try same(try FileManager.default.contentsOfDirectory(atPath: place.file("box/asks").path), [])
  }
  test("an answer and the board are for this person alone, and nothing is written twice") { place in
    let box = try FolderMailbox(folder: place.file("box"))
    let ask = FolderAsk(id: "00000001-0000-4000-8000-000000000000", at: 0, action: .stay, person: anna)
    try box.answer(FolderReply(error: .notFound), to: ask)
    let answer = place.file("box/answers/\(ask.id).json")
    try same(read(answer), #"{"error":"SPACE_FOLDER_NOT_FOUND"}"#)
    try same(mode(answer), 0o600)
    try same(mode(place.file("box/answers")), 0o700)
    try box.publish(FolderBoard())
    let board = place.file("box/board.json")
    try same(read(board), #"{"aside":[],"failed":null,"folders":[],"gone":[],"version":1}"#)
    try same(mode(board), 0o600)
    func number() throws -> Int? {
      try FileManager.default.attributesOfItem(atPath: board.path)[.systemFileNumber] as? Int
    }
    let first = try number()
    try box.publish(FolderBoard())
    try same(try number(), first)
    try box.publish(FolderBoard(failed: .init(team: studio, person: anna, why: .noRoom)))
    try check(try number() != first)
    try check(read(board)?.contains(#""why":"no-room""#) == true)
    // Nobody has fetched it.
    try FileManager.default.setAttributes([.modificationDate: start.addingTimeInterval(-61)], ofItemAtPath: answer.path)
    _ = box.take(now: start)
    try same(read(answer), nil)
  }
}
