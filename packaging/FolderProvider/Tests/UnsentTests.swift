import Foundation

private let domain = Home.domain()
private let notice = "\(domain).unsent"
private let noRoom = FakeServer.Answer.refused(409, "QUOTA", ["need": 5, "free": 0])
private let cut: (Int, FakeServer.Asked) -> FakeSpace.Loss? = { _, _ in .request }

func unsentTests() {
  rowTests()
  countTests()
  patienceTests()
  noticeTests()
  useTests()
}

private extension Desk {
  func codes() throws -> [String] { try folder.board.state().problems.map(\.code) }
  /// The hour that lets go what is no longer wanted.
  func tomorrow() async throws -> [String] {
    clock.now.addTimeInterval(day)
    try await folder.tidy()
    return try codes()
  }
}

// The row at the file ----------------------------------------------------------------------------------

private func rowTests() {
  test("the row at a file stays until the file is sent, however long that takes") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    desk.space.instead["/uploads"] = [noRoom, noRoom]
    try same(try await desk.add("a.mp4", file), .trouble(.room))
    let first = try desk.folder.board.state().problems[0].at
    for _ in 0..<3 { try same(try await desk.tomorrow(), ["QUOTA"]) }
    try same(try await desk.add("a.mp4", file), .trouble(.room))
    let row = try desk.folder.board.state().problems[0]
    try same(row.since, first, "it is not a new trouble")
    try check(row.at > first + 2 * day)
    try same(try await desk.tomorrow(), ["QUOTA"])
    guard case .item = try await desk.add("a.mp4", file) else { throw Broken(description: "it was to be sent") }
    try same(try desk.codes(), [])
  }
  test("the row of a new file goes with the file, and not when its folder cannot be seen") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    desk.space.instead["/uploads"] = [noRoom]
    _ = try await desk.add("a.mp4", file)
    try FileManager.default.removeItem(at: file)
    let ground = desk.live["root"]
    desk.live["root"] = nil
    try same(try await desk.tomorrow(), ["QUOTA"], "nobody says where the folder is")
    desk.live["root"] = place.file("elsewhere")
    try same(try await desk.tomorrow(), ["QUOTA"], "it is not there")
    desk.live["root"] = ground
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: ground!.path)
    try same(try await desk.tomorrow(), ["QUOTA"], "nobody may look into it")
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: ground!.path)
    try same(try await desk.tomorrow(), [])
  }
  test("the row of a new file goes with the folder it lay in") { place in
    let desk = try await Desk(place, [row("d", "folder")])
    desk.space.instead["/uploads"] = [noRoom]
    _ = try await desk.add("a.mp4", desk.file("one"), in: "d")
    try same(try await desk.tomorrow(), ["QUOTA"], "the space has the folder")
    desk.space.change("d", ["state": "trashed"])
    try await desk.hear()
    try same(try await desk.tomorrow(), [])
  }
  test("the row of a changed file stays while the space or the folder has the file") { place in
    let desk = try await Desk(place, [row("f0")])
    desk.live["f0"] = try desk.lies("f0", "two")
    desk.space.instead["/uploads"] = [noRoom]
    try same(try await desk.edit("f0", file: desk.live["f0"], base: "v1"), .trouble(.room))
    let (ground, file) = (desk.live["root"], desk.live["f0"])
    desk.live["f0"] = nil
    try same(try await desk.tomorrow(), ["QUOTA"], "the space has it")
    desk.space.change("f0", ["state": "trashed"])
    try await desk.hear()
    desk.live["root"] = nil
    try same(try await desk.tomorrow(), ["QUOTA"], "the system says nothing about any file")
    (desk.live["root"], desk.live["f0"]) = (ground, file)
    try same(try await desk.tomorrow(), ["QUOTA"], "it lies there")
    desk.live["f0"] = nil
    try same(try await desk.tomorrow(), [])
  }
  test("a file that the system offers under another number keeps its one row") { place in
    let desk = try await Desk(place, [row("d", "folder")])
    let file = try desk.lies("a.mp4", "one")
    desk.space.instead["/uploads"] = [noRoom, noRoom, noRoom]
    _ = try await desk.add("a.mp4", file)
    let first = try desk.folder.board.state().problems[0].at
    _ = try await desk.add("a.mp4", desk.file("three"), as: "t3", in: "d")
    desk.clock.now += 60
    _ = try await desk.add("a.mp4", file, as: "t2")
    let rows = try desk.folder.board.state().problems
    try same(rows.map(\.item).sorted(), ["t2", "t3"])
    try same(rows.first { $0.item == "t2" }?.since, first)
    guard case .item = try await desk.add("a.mp4", file, as: "t4") else {
      throw Broken(description: "it was to be sent")
    }
    try same(try desk.folder.board.state().problems.map(\.item), ["t3"])
  }
}

// What is not sent -------------------------------------------------------------------------------------

private func countTests() {
  test("a file that is not sent is known by its row, by its turn or by the system, and counted once") { place in
    let desk = try await Desk(place, files(2))
    let (a, b) = (try desk.lies("a.mp4", "a"), try desk.lies("b.mp4", "b"))
    desk.space.instead["/uploads"] = [noRoom]
    _ = try await desk.add("a.mp4", a)
    let refused = Date(timeIntervalSince1970: try desk.folder.board.state().problems[0].at)
    desk.space.lose = cut
    let began = desk.clock.now
    _ = try await desk.add("b.mp4", b, as: "t2")
    _ = try await desk.add("b.mp4", b, as: "t3")
    // The queue is asked again after the hour, and then the refused file is in it too.
    try await desk.folder.tidy()
    let all = try await desk.folder.unsent(pending: ["f0": start, "t2": start])
    try same(all.map(\.item), ["t1", "t2", "f0"])
    try same(all.map(\.code), ["QUOTA", nil, nil])
    try same(all.map(\.since), [refused, began, start])
    try same(all.map(\.isPutOff), [false, true, true])
  }
  test("a file that is on its way for the first time is not put off") { place in
    let desk = try await Desk(place)
    _ = try desk.lies("a.mp4", "x")
    _ = try desk.folder.outbox.newFile(
      "t1", in: "root", named: "a.mp4", content: place.content("x"), savedAt: "", epoch: epoch, now: start)
    try same(try await desk.folder.unsent(pending: [:]), [.init(item: "t1", code: nil, since: start)])
  }
  test("what has come, what is gone and what is being deleted is not counted") { place in
    let desk = try await Desk(place, files(3))
    let (a, b) = (try desk.lies("a.mp4", "a"), try desk.lies("b.mp4", "b"))
    desk.space.lose = cut
    _ = try await desk.add("a.mp4", a)
    _ = try await desk.add("b.mp4", b, as: "t2")
    for id in ["f1", "f2"] { _ = try await desk.edit(id, file: desk.file("new \(id)"), base: "v1") }
    try same(try await desk.folder.unsent(pending: [:]).map(\.item).sorted(), ["f1", "f2", "t1", "t2"])
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(120)
    _ = try await desk.add("a.mp4", a, as: "t3")
    try FileManager.default.removeItem(at: b)
    desk.space.change("f1", ["state": "trashed"])
    try await desk.hear()
    try await desk.remove(["f0", "f2"])
    try same(try await desk.folder.unsent(pending: ["f0": start]), [])
  }
  test("the files of a folder that is being deleted are not counted, however deep") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", in: "d", "folder")] + files(2, in: "e"))
    try await desk.remove(["d"])
    try same(try await desk.folder.unsent(pending: ["e": start, "f0": start, "f1": start]), [])
  }
  test("a new file of a deleted folder is not counted while the question stands") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(60, in: "d") + files(60, prefix: "g"))
    desk.space.lose = cut
    _ = try await desk.add("new.mp4", desk.file("new"), in: "d")
    _ = try await desk.add("other.mp4", desk.lies("other.mp4", "other"), as: "t2")
    _ = try await desk.edit("f0", file: desk.file("changed"), base: "v1")
    try same(try desk.folder.outbox.waiting(now: desk.clock.now), 3)
    try await desk.remove(["d"], .erase)
    desk.space.lose = { _, asked in asked.path == "/uploads" ? .request : nil }
    desk.clock.sleep(120)
    try await desk.settle()
    try same(try desk.question().files, 60)
    try same(try await desk.folder.unsent(pending: [:]).map(\.item), ["t2"])
    try same(try desk.folder.board.state().waiting, 1)
  }
  test("a file that was taken out of a deleted folder is counted") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", "folder")] + files(3, in: "d"))
    try await desk.remove(["d", "f2"])
    let pending = ["f0": start, "f1": start, "f2": start]
    let places = ["f0": "e", "f1": "d", "f2": "e"]
    try same(try await desk.folder.unsent(pending: pending, in: places).map(\.item), ["f0"])
  }
  test("all that lies in a folder that was taken out of a deleted one is counted") { place in
    let folders = [("s", "d"), ("t", "s"), ("x", "s"), ("a", "d"), ("b", "d")].map { row($0.0, in: $0.1, "folder") }
    let inside = [("f0", "s"), ("f1", "t"), ("f2", "x"), ("f3", "a"), ("f4", "d")].map { row($0.0, in: $0.1) }
    let desk = try await Desk(place, [row("d", "folder"), row("e", "folder")] + folders + inside)
    try await desk.remove(["d", "x"])
    let pending = Dictionary(uniqueKeysWithValues: (0..<5).map { ("f\($0)", start) })
    // The last two lie in each other while the system is told of a move.
    let places = ["s": "e", "a": "b", "b": "a"]
    try same(try await desk.folder.unsent(pending: pending, in: places).map(\.item), ["f0", "f1"])
  }
  test("the move of a file out of a deleted folder is on its way while the question stands") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", "folder")] + files(60, in: "d") + files(60, prefix: "g"))
    desk.space.lose = cut
    _ = try await desk.edit("f0", parent: "e", home: "d")
    _ = try await desk.edit("f1", name: "f1 2", home: "d")
    try await desk.remove(["d"], .erase)
    try await desk.settle()
    try same(try desk.question().files, 60)
    try same(try desk.folder.board.state().waiting, 1)
  }
  test("a new file is counted while the old one of its name waits for an answer") { place in
    let desk = try await Desk(place, files(70))
    try await desk.remove((0..<60).map { "f\($0)" })
    try await desk.settle()
    _ = try desk.question()
    desk.space.lose = cut
    _ = try await desk.add("f0", desk.lies("f0", "new"))
    try same(try await desk.folder.unsent(pending: [:]).map(\.item), ["t1"])
  }
  test("a deletion that was refused is not a file that was not sent") { place in
    let desk = try await Desk(place, files(9))
    desk.space.instead = ["/items/trash": Array(repeating: .refused(500, "INTERNAL"), count: 10)]
    try await desk.remove(["f0"])
    for _ in 0..<20 {
      if try !desk.codes().isEmpty { break }
      desk.clock.sleep(60)
      try await desk.settle()
    }
    try same(try desk.codes(), ["INTERNAL"])
    try same(try await desk.folder.unsent(pending: [:]), [])
  }
}

// When it is said --------------------------------------------------------------------------------------

private func patienceTests() {
  func told(
    _ files: [Unsent], _ connection: Board.Connection = .good, for time: TimeInterval = 0
  ) -> [String] {
    FolderUnsent.toTell(files, connection, since: start.addingTimeInterval(-time), now: start)
  }
  func file(_ item: String, _ age: TimeInterval, _ code: String? = nil, isPutOff: Bool = false) -> Unsent {
    .init(item: item, code: code, since: start.addingTimeInterval(-age), isPutOff: isPutOff)
  }
  test("what only the person can end is told after half an hour, and all of it at once") { _ in
    try same(told([file("a", 1799, "QUOTA")]), [])
    try same(told([file("a", 1800, "QUOTA")]), ["a"])
    try same(told([file("b", 5, "TOO_LARGE"), file("a", 1800, "QUOTA"), file("c", 5)]), ["a", "b"])
    try same(told([file("a", 3 * day, "STILL_OPEN")]), [], "it leaves when its program closes it")
  }
  test("a file on its way is told about only when it was put off for a day") { _ in
    try same(told([file("a", 3 * day)]), [], "a big file")
    try same(told([file("a", day - 1, isPutOff: true)]), [])
    try same(told([file("a", day, isPutOff: true), file("b", 60, isPutOff: true)]), ["a"])
  }
  test("each connection has its patience, and it counts from the later of the two") { _ in
    let table: [(Board.Connection, TimeInterval)] = [(.offline, 3600), (.signIn, 1800), (.updateSoty, 1800)]
    for (connection, time) in table {
      let name = connection.rawValue
      try same(told([file("a", day / 2)], connection, for: time - 1), [], name)
      try same(told([file("a", time - 1)], connection, for: day), [], name)
      try same(told([file("a", time), file("b", 5)], connection, for: time), ["a", "b"], name)
    }
    try same(told([file("a", 0)], .hold), ["a"], "a plan that is over is told at once")
    for connection in [Board.Connection.good, .removed, .otherHistory] {
      try same(told([file("a", day / 2)], connection, for: day), [], connection.rawValue)
    }
  }
  test("the same files are told about once a day, and a new one after an hour") { _ in
    let last = FolderUnsent(items: ["a", "b"], at: start.timeIntervalSince1970)
    func isNews(_ items: [String], _ time: TimeInterval) -> Bool {
      FolderUnsent.isNews(items, after: last, now: start.addingTimeInterval(time))
    }
    try check(FolderUnsent.isNews(["a"], after: nil, now: start))
    try check(!FolderUnsent.isNews([], after: nil, now: start))
    try check(!isNews([], 2 * day))
    try check(!isNews(["a"], day - 1))
    try check(isNews(["a"], day))
    try check(!isNews(["a", "c"], 3599))
    try check(isNews(["a", "c"], 3600))
    try check(isNews(["a"], -60), "the clock was set back")
  }
}

// The notice -------------------------------------------------------------------------------------------

private extension Home {
  func refuse(_ items: [String]) throws {
    let now = clock.now.timeIntervalSince1970
    try board().change { state in
      state.problems = items.map { item in
        state.problems.first { $0.item == item } ?? .init(item: item, name: "\(item).mp4", code: "QUOTA", at: now)
      }
    }
  }
  var told: [String] { mac.notices.filter { $0.id == notice }.map(\.body) }
}

private func noticeTests() {
  test("files that are not sent are told about in one notice, and a restart does not say it again") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    try home.refuse(["f0", "f1"])
    await home.later(1740)
    try same(home.told, [])
    await home.later(60)
    let window = MacNotice.Click.address(URL(string: "https://soty.test/team/\(studio)?spaceFolder=1")!)
    try same(
      home.mac.notices,
      [
        .init(
          id: notice, title: "Студія", body: "2 файли не надіслано", click: window,
          button: .init(title: "Показати", click: window))
      ])
    home.open()
    await home.later(60)
    await home.later(FolderKeeper.calm)
    await home.later(3600)
    try same(home.told.count, 1)
    try check(home.mac.standing[notice] != nil)
  }
  test("a new file that is not sent is told about before the day is over, the same ones after it") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    try home.refuse(["f0", "f1"])
    await home.later(1800)
    try home.refuse(["f0", "f1", "f2"])
    await home.later(3540)
    try same(home.told.count, 1)
    await home.later(60)
    try same(home.told, ["2 файли не надіслано", "3 файли не надіслано"])
    await home.later(day - 60)
    try same(home.told.count, 2)
    await home.later(60)
    try same(home.told.count, 3)
  }
  test("the notice goes when the files are sent, and the next trouble is told about again") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    try home.refuse(["f0", "f1"])
    await home.later(1800)
    try home.refuse(["f1"])
    await home.later(60)
    try check(home.mac.standing[notice] != nil, "one is still here")
    try home.refuse([])
    await home.later(60)
    try same(home.mac.standing, [:])
    try home.refuse(["f1"])
    await home.later(1740)
    try same(home.told.count, 1)
    await home.later(60)
    try same(home.told.count, 2)
  }
  test("the notice goes when the new file it was about is deleted") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("a.mp4", "x")
    let at = home.clock.now.timeIntervalSince1970
    try home.board().change {
      $0.problems = [.init(item: "t1", name: "a.mp4", code: "QUOTA", at: at, parent: "root")]
    }
    await home.later(1800)
    try same(home.told, ["1 файл не надіслано"])
    try FileManager.default.removeItem(at: home.mac.folder(domain).appendingPathComponent("a.mp4"))
    await home.later(60)
    try same(home.mac.standing, [:])
    try same(try await home.folder().problems, 0)
  }
  test("a network that is gone is told about after an hour, and its end takes the notice away") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "f0", name: "f0")]
    try home.board().change { $0.connection = .offline }
    home.space.lose = cut
    await home.later(60)
    await home.later(3540)
    try same(home.told, [])
    await home.later(60)
    try same(home.told, ["1 файл не надіслано"])
    home.mac.pending[domain] = []
    await home.later(60)
    try same(home.mac.standing, [:])
  }
  test("the person is told of a file that was taken out of a deleted folder, and of none that lay in it") { place in
    let home = Home(place, [row("d", "folder"), row("e", "folder")] + files(3, in: "d"))
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "f0", name: "f0", parent: "e"), .init(id: "f1", name: "f1", parent: "d")]
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    try deletions.add([Vanished(id: "d", seen: 1, baseContentV: nil)], now: home.clock.now)
    try home.board().change { $0.connection = .offline }
    home.space.lose = cut
    await home.later(60)
    await home.later(3600)
    try same(home.told, ["1 файл не надіслано"])
  }
  test("a list that the system does not give is not a sign that all is sent") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "f0", name: "f0")]
    try home.board().change { $0.connection = .hold }
    home.space.lose = cut
    await home.later(FolderKeeper.calm)
    try same(home.told.count, 1)
    home.open()
    home.mac.isSilent = true
    await home.later(60)
    await home.later(60)
    try check(home.mac.standing[notice] != nil)
    home.mac.isSilent = false
    home.mac.pending[domain] = []
    await home.later(60)
    try same(home.mac.standing, [:])
  }
  test("after a start and after a sleep nothing is said for ten minutes") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    try home.refuse(["f0"])
    home.open()
    await home.later(3 * 3600)
    await home.later(300)
    try same(home.told, [], "Soty has just been started")
    await home.keeper.awoke()
    await home.later(FolderKeeper.calm - 60)
    try same(home.told, [], "the Mac has just woken")
    await home.later(60)
    try same(home.told.count, 1)
  }
  test("a folder that stands keeps its number after the queue has let the files go") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("a.mp4", "x")
    _ = try home.outbox().newFile(
      "t1", in: "root", named: "a.mp4", content: place.content("x"), savedAt: "", epoch: epoch, now: home.clock.now)
    try home.board().change { $0.connection = .hold }
    home.space.lose = cut
    await home.later(60)
    await home.later(2 * day)
    try same(try await home.folder().unsent, 1)
    try home.board().change { $0.connection = .good }
    await home.settle()
    try same(try await home.folder().unsent, 0, "the last count is a minute old")
  }
  test("a file on its way down is not one that is not sent") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "f0", name: "f0", isComing: true)]
    try home.board().change { $0.connection = .hold }
    home.space.lose = cut
    await home.later(60)
    await home.later(FolderKeeper.calm)
    try same(home.told, [])
    try same(try await home.folder().unsent, 0)
  }
  test("a folder that is to go when all is sent does not go while it stands, nor in the minute after it") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    try home.board().change { $0.connection = .hold }
    home.space.lose = cut
    _ = await home.ask(.turnOff) { $0.when = "sent" }
    await home.later(2 * day)
    try same(try await home.folder().phase, .waiting, "nobody names a file, and nobody knows")
    home.space.lose = { _, _ in nil }
    await home.later(60)
    try same(try await home.folder().connection, "good")
    try same(try await home.folder().phase, .waiting, "the system has not offered its files yet")
    await home.later(60)
    try same(await home.keeper.board().folders, [])
  }
  test("a folder that is to go when all is sent asks again after an answer that only the extension has had") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    try home.board().change { $0.connection = .updateSoty }
    _ = await home.ask(.turnOff) { $0.when = "sent" }
    try same(try await home.folder().phase, .waiting)
    await home.later(60)
    try same(try await home.folder().connection, "good")
    await home.later(60)
    try same(await home.keeper.board().folders, [])
  }
  test("a folder that is taken away takes its notice with it") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    try home.refuse(["f0"])
    await home.later(1800)
    try check(home.mac.standing[notice] != nil)
    _ = await home.ask(.turnOff) { $0.when = "aside" }
    await home.settle()
    try same(home.mac.standing[notice], nil)
  }
}

// What was in use --------------------------------------------------------------------------------------

private func useTests() {
  test("a deleted file that a task has used is told about, once with its launches") { place in
    let desk = try await Desk(place, files(9))
    desk.space.launches = ["Launch": ["f0"]]
    desk.space.tasks = ["Task 1": ["f0", "f1"], "Task 2": ["f1"]]
    try await desk.remove(["f0", "f1", "f2"])
    try await desk.settle()
    let told = try desk.folder.board.event(.launched)?.entries ?? []
    try same(told.map(\.item), ["f0", "f1"])
    try same(told.map(\.reason), [.launched(["Launch"]), .launched([])])
    try same(told.map(\.tasks), [["Task 1"], ["Task 1", "Task 2"]])
  }
  test("«put back» works for a file of a task, and one without a name does not spoil the answer") { place in
    let desk = try await Desk(place, files(9))
    (desk.space.launches, desk.space.tasks) = (["": ["f1"]], ["": ["f0"]])
    try await desk.remove(["f0", "f1"])
    try await desk.settle()
    let told = try desk.folder.board.event(.launched)?.entries ?? []
    try same(told.map(\.reason), [.launched([]), .launched([""])])
    try same(told.map(\.tasks), [[""], nil])
    try check(try desk.folder.outbox.wantBack(party: told[0].group ?? ""))
    try await desk.settle()
    try check(desk.isLive(["f0", "f1"]))
  }
  test("the notice says where the file was in use, and stays clear without a name") { _ in
    func text(_ launches: [String], _ tasks: [String]?, _ language: InterfaceLanguage = .uk) -> String {
      let entry = Board.Entry(item: "x", name: "x.mp4", reason: .launched(launches), tasks: tasks)
      return FolderWords(language).event(.init(kind: .launched, entries: [entry])).body
    }
    let table: [([String], [String]?, String, String)] = [
      (["А"], nil, "Файл був у запуску „А“", "The file was in launch “А”"),
      ([], ["Б"], "Файл був у завданні „Б“", "The file was in task “Б”"),
      (["А"], ["Б"], "Файл був у запуску „А“ та завданні „Б“", "The file was in launch “А” and task “Б”"),
      (["А", "Б", "В"], nil, "Файл був у запусках „А“, „Б“ і ще 1", "The file was in launches “А”, “Б” and 1 more"),
      ([""], nil, "Файл був у запуску", "The file was in a launch"),
      ([], [""], "Файл був у завданні", "The file was in a task"),
      ([], ["", ""], "Файл був у завданнях", "The file was in tasks")
    ]
    for (launches, tasks, ukrainian, english) in table {
      try same(text(launches, tasks), ukrainian)
      try same(text(launches, tasks, .en), english)
    }
  }
  test("one notice about several files says whether launches or tasks had them") { _ in
    func text(_ all: [(launches: [String], tasks: [String]?)]) -> String {
      let entries = all.map { Board.Entry(item: "x", name: "x", reason: .launched($0.launches), tasks: $0.tasks) }
      return FolderWords(.uk).event(.init(kind: .launched, entries: entries)).body
    }
    try same(text([(["А"], nil), (["Б"], nil)]), "Були в запусках")
    try same(text([([], ["А"]), ([], ["Б"])]), "Були в завданнях")
    try same(text([(["А"], nil), ([], ["Б"])]), "Були в запусках та завданнях")
  }
  test("the page hears the names of the tasks beside those of the launches") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.board().add(
      .launched, .init(item: "x", name: "x.mp4", reason: .launched(["А", ""]), group: "g", tasks: ["Б"]))
    await home.settle()
    try same(try await home.folder().notices.flatMap(\.entries).map(\.names), [["А", "Б"]])
  }
}
