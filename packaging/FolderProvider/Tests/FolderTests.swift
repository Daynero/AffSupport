import FileProvider
import Foundation
import os

/// One computer with the folder of one space. The tests are the system: they call what it calls.
final class Desk {
  let place: Place
  let space: FakeSpace
  let clock = Clock()
  private let passes: PassStore
  private(set) var folder: SpaceFolder!
  /// Where something lies in the folder. The core looks for several files at once, and a test changes this meanwhile.
  var live: [String: URL] {
    get { seeking.withLock { lying } }
    set { seeking.withLock { lying = newValue } }
  }
  private var lying: [String: URL] = [:]
  /// Files whose content is only in the space, by the name.
  var distant: Set<String> = []
  /// Whose file lies under this name, when it is not that of `live`.
  var holders: [String: String] = [:]
  /// Happens while the system looks for something.
  var seeks: (String) async -> Void {
    get { seeking.withLock { happening } }
    set { seeking.withLock { happening = newValue } }
  }
  private var happening: (String) async -> Void = { _ in }
  /// Happens while the content of a file is being read, before its end.
  var reads: () async throws -> Void = {}
  /// What the system was asked the place of.
  private(set) var sought: [String] = []
  private let seeking = NSLock()
  /// Happens while the core sleeps.
  var meanwhile: () async throws -> Void = {}
  /// Nobody has asked for anything yet.
  private let isDeaf: Bool

  init(_ place: Place, _ rows: [Fields] = [], isDeaf: Bool = false) async throws {
    (self.place, self.isDeaf) = (place, isDeaf)
    space = FakeSpace(rows)
    passes = try place.signedIn()
    let clock = self.clock
    space.clock = { clock.now }
    try await open()
  }

  /// Also what follows when the process was killed: nothing is left but the disk.
  func open() async throws {
    let clock = self.clock
    let client = SpaceFolderClient(base: FakeServer.base, passes: passes, hostHash: host, transport: space)
    let world = SpaceFolder.World(
      clock: { clock.now },
      sleep: { [unowned self] seconds in
        clock.sleep(seconds)
        try await self.meanwhile()
      },
      place: { [unowned self] id in
        self.seeking.withLock { self.sought.append(id) }
        await self.seeks(id)
        return self.live[id]
      },
      isHere: { [unowned self] file in !self.distant.contains(file.lastPathComponent) && Stillness.isHere(file) },
      holder: { [unowned self] file in self.holders[file.lastPathComponent] },
      read: { [unowned self] file in
        try await self.reads()
        return try FileContent(of: file)
      })
    close()
    folder = try SpaceFolder(folder: place.folder, client: client, world: world)
    if !isDeaf { try await hear() }
  }
  func close() { folder = nil }
  /// The system has everything the space has.
  func hear() async throws {
    _ = try? await folder.refresh()
    if let anchor = try folder.anchor() { try folder.heard(anchor) }
  }

  /// A file the system hands over.
  func file(_ text: String, changed: Date = start.addingTimeInterval(-60)) throws -> URL {
    let url = place.file("saved-\(UUID().uuidString)")
    try write(text, to: url, changed: changed)
    return url
  }
  /// A file in the folder.
  func lies(
    _ name: String, _ text: String, in home: String = "folder", changed: Date = start.addingTimeInterval(-60)
  ) throws -> URL {
    let folder = place.file(home)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    if home == "folder" { live["root"] = folder }
    try write(text, to: folder.appendingPathComponent(name), changed: changed)
    return folder.appendingPathComponent(name)
  }
  private func write(_ text: String, to url: URL, changed: Date) throws {
    try Data(text.utf8).write(to: url)
    try FileManager.default.setAttributes([.modificationDate: changed], ofItemAtPath: url.path)
  }

  func add(
    _ name: String, _ file: URL?, as template: String = "t1", in parent: String = "root",
    _ kind: SpaceFolder.Newcomer.Kind = .file, mayExist: Bool = false
  ) async throws -> SpaceFolder.Reply {
    try await folder.create(
      .init(
        template: template, parent: parent, name: name, kind: kind, file: file, savedAt: start, mayExist: mayExist))
  }
  /// The system takes its request back while the first part is on its way.
  func cancelled(_ name: String, _ file: URL, in parent: String = "root") async throws {
    try await cancelled { try await self.add(name, file, in: parent) }
  }
  func cancelled(_ body: @escaping () async throws -> SpaceFolder.Reply) async throws {
    space.slowness = 30
    let before = space.puts
    let call = Task { try await body() }
    while space.puts == before { try await Task.sleep(nanoseconds: 5_000_000) }
    call.cancel()
    _ = try? await call.value
    space.slowness = 0
  }
  func edit(
    _ id: String, name: String? = nil, parent: String? = nil, file: URL? = nil, base: String? = nil,
    home: String = "root", isFromTrash: Bool = false, isFolder: Bool = false
  ) async throws -> SpaceFolder.Reply {
    try await folder.modify(
      .init(
        id: id, name: name, parent: parent, file: file, base: base, savedAt: start, home: (home, name ?? id),
        isFromTrash: isFromTrash, isFolder: isFolder))
  }
  /// The person has put it back with all that lies in it: where the folders are now, and the files under them.
  func putBack(_ folders: [String: String], _ files: [String: String]) throws {
    for (id, path) in folders {
      let url = place.file("folder/\(path)")
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
      live[id] = url
      holders[url.lastPathComponent] = id
    }
    for (id, folder) in files { live[id] = try lies(id, id, in: "folder/\(folder)") }
  }
  /// The space as paths, without what lies in its root only to fill it.
  func tree() -> [String] {
    let rows = space.rowsNow
    func path(_ id: String) -> String? {
      guard id != "root" else { return "" }
      guard let row = rows[id], row["state"] as? String == "active" else { return nil }
      return path(row["parentId"] as! String).map { $0 + "/" + (row["name"] as! String) }
    }
    return rows.keys.compactMap(path).filter { !$0.hasPrefix("/h") && !$0.isEmpty }.sorted()
  }
  @discardableResult
  func remove(_ ids: [String], _ how: Removal = .trash) async throws -> [SpaceFolder.Reply] {
    var replies: [SpaceFolder.Reply] = []
    for id in ids { replies.append(try await folder.remove(id, named: id, how, base: nil)) }
    return replies
  }
  /// It lies in the trash of this Mac now, and in that of Soty.
  func throwAway(_ id: String) async throws {
    try await remove([id])
    try await settle()
    _ = try await folder.remove(id, named: "\(id) 08.00.00", .trash, base: nil)
  }
  /// After the pause that ends a group.
  @discardableResult
  func settle() async throws -> SpaceFolder.Settled {
    clock.now.addTimeInterval(Deletions.quiet)
    return try await folder.settle()
  }
  /// The app has its own eyes on the same files.
  func answer(_ answer: Deletions.Answer) async throws {
    let asked = try question()
    let mirror = try Mirror(folder: place.folder)
    let deletions = try Deletions(folder: place.file("deletions"), mirror: mirror)
    _ = try deletions.answer(answer, to: asked.group, shown: asked.files, now: clock.now)
    _ = try await settle()
  }
  func question(line: Int = #line) throws -> Board.Question {
    let questions = try folder.board.state().questions
    guard questions.count == 1 else { throw Broken(description: "line \(line): \(questions.count) questions") }
    return questions[0]
  }
  func isLive(_ ids: [String]) -> Bool { ids.allSatisfy { space.state($0) == "active" } }
}

private func ids(_ range: Range<Int>) -> [String] { range.map { "f\($0)" } }
private func shown(_ reply: SpaceFolder.Reply, line: Int = #line) throws -> SpaceItem {
  guard case .item(let item, _) = reply else { throw Broken(description: "line \(line): \(reply)") }
  return item
}
/// The board without the time to look once more for files that these tests lay nowhere, and without the break of the
/// connection, which only the app forgets.
private func rested(_ desk: Desk) throws -> Board.State {
  var state = try desk.folder.board.state()
  (state.wake, state.easeAt) = (nil, nil)
  return state
}
private func isWaiting(_ replies: [SpaceFolder.Reply]) -> Bool { replies.allSatisfy { $0 == .trouble(.waits) } }
private let cut: (Int, FakeServer.Asked) -> FakeSpace.Loss? = { _, _ in .request }
/// The space has the upload, and nothing is heard of it from then on.
private func cutAtTheEnd() -> (Int, FakeServer.Asked) -> FakeSpace.Loss? {
  var isOver = false
  return { _, asked in
    if asked.path == "/uploads/complete" {
      isOver = true
      return .answer
    }
    return isOver ? .request : nil
  }
}

func folderTests() {
  newTests()
  changeTests()
  vanishTests()
  questionTests()
  damageTests()
}

// What comes -------------------------------------------------------------------------------------------

private func newTests() {
  test("a new file comes once, however often the system asks") { place in
    let desk = try await Desk(place)
    let id = try shown(try await desk.add("a.mp4", desk.file("one"))).id
    try same(try shown(try await desk.add("a.mp4", desk.file("one"))).id, id)
    try await desk.open()
    try same(try shown(try await desk.add("a.mp4", desk.file("one"))).id, id)
    try same(desk.space.count("/uploads"), 1)
    // It was saved again before the system had heard its number.
    try same(try shown(try await desk.add("a.mp4", desk.file("two"))).contentV, try place.content("two").id)
    try same(desk.space.live().count, 1)
  }
  test("what programs leave beside the files stays on this computer") { place in
    let desk = try await Desk(place)
    let file = try desk.file("x")
    for name in [".DS_Store", "~$letter.docx", ".~lock.a.odt#", "Icon\r", "copy.sotycatalog"] {
      try same(try await desk.add(name, file), .excluded, name)
    }
    try same(try await desk.add("link", nil, .link), .excluded)
    try same(try await desk.add("Tool.app", nil, as: "t2", .folder), .excluded)
    try same(desk.space.count("/uploads") + desk.space.count("/folders"), 0)
    try same(try desk.folder.board.state().problems.map(\.code), ["PROGRAM"], "only a program is told about")
  }
  test("a new file without its content is an error and not a folder") { place in
    let desk = try await Desk(place)
    try same(try await desk.add("a.mp4", nil), .trouble(.refused(nil)))
    try same(desk.space.count("/folders"), 0)
    try same(try desk.folder.board.state().problems.map(\.item), ["t1"])
  }
  test("what the system offers after it has forgotten everything is not taken twice") { place in
    let rows = [
      row("d", "folder", name: "Films"), row("c", "catalog", name: "C"),
      row("f", in: "d", name: "a.mp4", contentV: try place.content("same").id)
    ]
    let desk = try await Desk(place, rows)
    try same(try shown(try await desk.add("films", nil, .folder, mayExist: true)).id, "d")
    try same(try shown(try await desk.add("a.mp4", nil, in: "d", mayExist: true)).id, "f")
    try same(try await desk.add("b.mp4", nil, in: "d", mayExist: true), .removed, "nobody has its content")
    try same(try shown(try await desk.add("C.sotycatalog", desk.file("x"), mayExist: true)).id, "c")
    try same(desk.space.count("/uploads") + desk.space.count("/folders"), 0)
    try same(try shown(try await desk.add("a.mp4", desk.file("same"), in: "d", mayExist: true)).id, "f")
    try same(desk.space.live().count, 1)
  }
  test("a catalogue that an older Soty laid here without its ending is not a new file") { place in
    let desk = try await Desk(
      place, [row("c", "catalog", name: "C"), row("d", "folder"), row("e", "folder"), row("f", in: "e", name: "C")])
    let old = try desk.file("https://soty.test/team/1?updater=1&catalog=c\n")
    try same(try shown(try await desk.add("C", old, mayExist: true)).id, "c")
    try same(desk.space.count("/uploads"), 0)
    desk.space.change("c", ["name": "D", "metaV": 2])
    try await desk.hear()
    try same(try shown(try await desk.add("C", old, mayExist: true)).id, "c", "Soty has renamed it since")
    try same(try shown(try await desk.add("C", old, in: "d", mayExist: true)).id, "c", "Soty has moved it since")
    let own = try shown(try await desk.add("C", desk.file("mine"), mayExist: true))
    try check(own.id != "c", "a file of its own under the same name is sent")
    try same(desk.space.count("/uploads"), 1)
    let other = try shown(try await desk.add("C", old, as: "t2", in: "e", mayExist: true))
    try check(other.id != "c", "a file has this name there")
    let note = try desk.file("Our catalogue:\nhttps://soty.test/team/1?updater=1&catalog=c\n")
    try check(try shown(try await desk.add("N", note, as: "t3", mayExist: true)).id != "c", "a note is not a catalogue")
  }
  test("without a connection a new file waits, and then it comes once") { place in
    let desk = try await Desk(place)
    desk.space.lose = cut
    try same(try await desk.add("a.mp4", desk.file("one")), .trouble(.unreachable))
    var state = try desk.folder.board.state()
    try same(state.connection, .offline)
    try same(state.waiting, 1)
    try same(state.problems, [], "no error at the file")
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    try await desk.open()
    _ = try shown(try await desk.add("a.mp4", desk.file("one")))
    state = try desk.folder.board.state()
    try same(state.connection, .good)
    try same(state.waiting, 0)
    try same(desk.space.live().count, 1)
  }
  test("without room the file says so until there is some") { place in
    let desk = try await Desk(place)
    desk.space.instead["/uploads"] = [.refused(409, "QUOTA", ["need": 5, "free": 0])]
    try same(try await desk.add("a.mp4", desk.file("one")), .trouble(.room))
    try same(try await desk.add("a.mp4", desk.file("one")), .trouble(.room), "it is not asked again so soon")
    try same(try desk.folder.board.state().problems.map(\.code), ["QUOTA"])
    try await desk.folder.tidy()
    _ = try shown(try await desk.add("a.mp4", desk.file("one")))
    try same(try desk.folder.board.state().problems, [])
  }
  test("a file that was deleted on its way holds no room for the next one") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("wrong.mp4", "one")
    try await desk.cancelled("wrong.mp4", file)
    try FileManager.default.removeItem(at: file)
    desk.space.room = 5
    _ = try shown(try await desk.add("right.mp4", desk.lies("right.mp4", "two"), as: "t2"))
    try same(desk.space.count("/uploads/abort"), 1)
    try same(try desk.folder.board.state().problems, [])
    // ⌘Z: it begins anew, for its upload is over.
    _ = try shown(try await desk.add("wrong.mp4", desk.lies("wrong.mp4", "one")))
    try same(desk.space.live().count, 2)
  }
  test("a folder that is thrown away holds no room for what was on its way into it") { _ in
    for end in ["deleted", "in the trash", "erased"] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(200))
      let file = try desk.lies("a.mp4", "one")
      desk.live["d"] = file.deletingLastPathComponent()
      try await desk.cancelled("a.mp4", file, in: "d")
      switch end {
      case "deleted": try await desk.remove(["d"])
      case "in the trash":
        let trash = desk.place.file(".Trash").appendingPathComponent("d")
        try FileManager.default.createDirectory(at: trash, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: file, to: trash.appendingPathComponent("a.mp4"))
        desk.live["d"] = trash
      default:
        desk.live["d"] = nil
        desk.space.erase("d")
        try await desk.hear()
      }
      desk.space.room = 5
      _ = try shown(try await desk.add("b.mp4", desk.file("two"), as: "t2"))
      try same(desk.space.count("/uploads/abort"), 1, end)
    }
  }
  test("the new content of a file that is deleted holds no room") { _ in
    for end in ["deleted", "erased"] {
      let desk = try await Desk(try Place(), files(200))
      let last = try desk.lies("f0", "last")
      desk.live["f0"] = last
      try await desk.cancelled { try await desk.edit("f0", file: last, base: "v1") }
      desk.space.room = 5
      try same(try await desk.add("b.mp4", desk.lies("b.mp4", "two"), as: "t2"), .trouble(.room), "it lies there still")
      if end == "deleted" {
        try await desk.remove(["f0"])
      } else {
        desk.space.erase("f0")
        try await desk.hear()
      }
      try await desk.folder.tidy()
      _ = try shown(try await desk.add("b.mp4", desk.lies("b.mp4", "two"), as: "t2"))
      try same(desk.space.count("/uploads/abort"), 1, end)
    }
  }
  test("in a full space nobody looks for the files that hold no room") { place in
    let desk = try await Desk(place, [row("d", "folder")])
    try await desk.cancelled("a.mp4", desk.lies("a.mp4", "one"))
    desk.space.room = 0
    for n in 2..<5 {
      try same(try await desk.add("\(n).mp4", desk.file("two"), as: "t\(n)", in: "d"), .trouble(.room))
    }
    let before = desk.sought.count
    try same(try await desk.folder.heldForNothing().count, 0)
    try same(Array(desk.sought.dropFirst(before)), ["root"], "only where a file with an upload lies")
  }
  test("a file that still lies in the folder keeps its room") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    try await desk.cancelled("a.mp4", file)
    desk.space.room = 5
    let next = try desk.lies("b.mp4", "two")
    let asked = desk.space.count("/uploads")
    try same(try await desk.add("b.mp4", next, as: "t2"), .trouble(.room))
    try same(desk.space.count("/uploads"), asked + 1, "nothing was let go")
    desk.live["root"] = place.file("elsewhere")
    try await desk.folder.tidy()
    try same(try await desk.add("b.mp4", next, as: "t2"), .trouble(.room), "nobody knows whether it is gone")
    try same(desk.space.count("/uploads/abort"), 0)
    _ = try shown(try await desk.add("a.mp4", file))
    try same(desk.space.uploads.count, 1, "the parts that had come have waited")
  }
  test("a file that is renamed while it is sent is sent to its end") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    let given = try desk.file("one")
    desk.space.slowness = 1
    let call = Task { try await desk.add("a.mp4", given) }
    while desk.space.puts == 0 { try await Task.sleep(nanoseconds: 5_000_000) }
    try FileManager.default.moveItem(at: file, to: file.deletingLastPathComponent().appendingPathComponent("c.mp4"))
    desk.space.room = 5
    try same(try await desk.add("b.mp4", desk.lies("b.mp4", "two"), as: "t2"), .trouble(.room))
    _ = try shown(try await call.value)
    try same(desk.space.count("/uploads/abort"), 0)
    try same(desk.space.uploads.count, 1)
  }
  test("a file that is asked for again before the first call is over keeps its upload") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    let given = try desk.file("one")
    desk.space.slowness = 1
    let first = Task { try await desk.add("a.mp4", given) }
    while desk.space.puts == 0 { try await Task.sleep(nanoseconds: 5_000_000) }
    let second = Task { try await desk.add("a.mp4", given) }
    while desk.space.puts == 1 { try await Task.sleep(nanoseconds: 5_000_000) }
    first.cancel()
    _ = try? await first.value
    try FileManager.default.moveItem(at: file, to: file.deletingLastPathComponent().appendingPathComponent("c.mp4"))
    desk.space.room = 5
    try same(try await desk.add("b.mp4", desk.lies("b.mp4", "two"), as: "t2"), .trouble(.room))
    _ = try shown(try await second.value)
    try same(desk.space.count("/uploads/abort"), 0)
  }
  test("the content that was saved again does not wait for the room of the old one") { place in
    let desk = try await Desk(place)
    try await desk.cancelled("a.mp4", desk.lies("a.mp4", "one"))
    desk.space.room = 5
    _ = try shown(try await desk.add("a.mp4", desk.lies("a.mp4", "four")))
    try same(desk.space.count("/uploads/abort"), 1)
  }
  test("no room is asked about twice at most") { place in
    let desk = try await Desk(place)
    let file = try desk.lies("a.mp4", "one")
    try await desk.cancelled("a.mp4", file)
    try FileManager.default.removeItem(at: file)
    desk.space.room = 2
    let asked = desk.space.count("/uploads")
    try same(try await desk.add("b.mp4", desk.lies("b.mp4", "two"), as: "t2"), .trouble(.room))
    try same(desk.space.count("/uploads"), asked + 2)
    try same(try desk.folder.board.state().problems.map(\.code), ["QUOTA"])
  }
  test("what is no longer wanted is let go once an hour, however often the extension starts") { place in
    let desk = try await Desk(place)
    try same(try await desk.folder.tidy(), .init(isNews: true, again: start + 3600))
    try await desk.open()
    desk.clock.now += 600
    try same(try await desk.folder.tidy(), .init(isNews: false, again: start + 3600))
    desk.clock.now = start - 600
    try check(try await desk.folder.tidy().isNews, "the clock was set back")
    desk.clock.now += 3600
    try check(try await desk.folder.tidy().isNews)
  }
  test("an answer about the whole folder is not an error at the file") { _ in
    let table: [(Int, String?, SpaceFolder.Trouble, Board.Connection)] = [
      (401, "UNAUTHORIZED", .signIn, .signIn), (403, "RIGHT_LOST", .unreachable, .removed),
      (409, "SPACE_BLOCKED", .unreachable, .hold), (426, nil, .waits, .updateSoty)
    ]
    for (status, code, trouble, connection) in table {
      let desk = try await Desk(try Place())
      desk.space.instead["/uploads"] = [.refused(status, code)]
      try same(try await desk.add("a.mp4", desk.file("one")), .trouble(trouble), code ?? "")
      let state = try desk.folder.board.state()
      try same(state.connection, connection)
      try same(state.problems, [])
      try same(state.waiting, 1)
      _ = try shown(try await desk.add("a.mp4", desk.file("one")))
      try same(try desk.folder.board.state().connection, .good)
    }
  }
  test("in another history of the space nothing is sent") { place in
    let desk = try await Desk(place, files(2))
    desk.space.epoch = otherEpoch
    _ = try? await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .otherHistory)
    try await desk.remove(["f0"])
    try await desk.settle()
    try same(desk.space.trashed, [])
    try same(try desk.folder.board.state().connection, .otherHistory)
  }
  test("another history of the space is not over with the next answer") { place in
    let desk = try await Desk(place, files(2))
    desk.space.epoch = otherEpoch
    _ = try? await desk.folder.refresh()
    desk.space.epoch = epoch
    _ = try await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .otherHistory)
    desk.space.instead["/changes"] = [.refused(403, "RIGHT_LOST")]
    _ = try? await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .otherHistory, "the app puts everything aside first")
  }

  test("a closed folder names the history of the space") { place in
    func closed(_ code: String, _ named: String?, _ reason: String? = nil) -> FakeServer.Answer {
      .refused(403, code, ["reason": orNull(reason), "epoch": orNull(named)])
    }
    let desk = try await Desk(place, files(2))
    func said() throws -> Board.State { try desk.folder.board.state() }
    for named in [nil, epoch] {
      desk.space.instead["/changes"] = [closed("FOLDER_OFF", named)]
      _ = try? await desk.folder.refresh()
      try same(try said().connection, .removed)
      try same(try said().hasOtherHistory, nil)
    }
    desk.space.instead["/changes"] = [closed("FOLDER_OFF", otherEpoch)]
    _ = try? await desk.folder.refresh()
    try same(try said().connection, .removed, "nobody is let in, and no new folder comes")
    try same(try said().hasOtherHistory, true)
    _ = try await desk.folder.refresh()
    try check(try said().isOfOtherHistory, "not over with the next answer")
    try check(await !desk.folder.mayMakeRoom())

    let sending = try await Desk(try Place())
    sending.space.instead["/uploads"] = [closed("RIGHT_LOST", otherEpoch)]
    _ = try await sending.add("a.mp4", sending.file("one"))
    try same(try sending.folder.board.state().connection, .removed)
    try same(try sending.folder.board.state().hasOtherHistory, true)

    let reading = try await Desk(try Place(), files(1))
    let body = Data(#"{"error":"MOUNT_CLOSED","reason":"UNMOUNTED","epoch":"\#(otherEpoch)"}"#.utf8)
    _ = try reading.folder.explain(Refusal(status: 403, code: "MOUNT_CLOSED", body: body), at: "f0", "f0")
    try same(try reading.folder.board.state().connection, .removed)
    try same(try reading.folder.board.state().hasOtherHistory, true)

    // The person may turn the folder off instead of signing in again.
    let replaced = try await Desk(try Place(), files(1))
    replaced.space.instead["/changes"] = [closed("MOUNT_CLOSED", otherEpoch, "REPLACED")]
    _ = try? await replaced.folder.refresh()
    try same(try replaced.folder.board.state().connection, .signIn)
    try same(try replaced.folder.board.state().hasOtherHistory, true)

    let empty = try await Desk(try Place(), files(1), isDeaf: true)
    empty.space.instead["/snapshot"] = [closed("FOLDER_OFF", otherEpoch)]
    _ = try? await empty.folder.refresh()
    try same(try empty.folder.board.state().connection, .removed)
    try same(try empty.folder.board.state().hasOtherHistory, nil, "there is no list yet")
  }

  // A file somebody is still writing into

  test("a file that is still written does not come") { place in
    let desk = try await Desk(place)
    // The program has it open and is silent for longer than ten seconds: the system brings an old copy.
    let live = try desk.lies("a.mp4", String(repeating: "x", count: 16), changed: start)
    let old = try desk.file("x", changed: start.addingTimeInterval(-60))
    desk.clock.now = start.addingTimeInterval(15)
    try same(try await desk.add("a.mp4", old), .trouble(.unfinished))
    // The same size and another time.
    let other = try desk.file(String(repeating: "y", count: 16), changed: start.addingTimeInterval(-61))
    try same(try await desk.add("a.mp4", other), .trouble(.unfinished))
    try same(desk.space.count("/uploads"), 0)
    try same(try desk.folder.board.state().problems, [], "no error at the file")
    try same(try shown(try await desk.add("a.mp4", live)).contentV, try FileContent(of: live).id)
    try same(try desk.folder.outbox.unfinished(), [])
  }
  test("a copy that has lost its time goes after a minute") { place in
    let desk = try await Desk(place)
    _ = try desk.lies("a.mp4", "whole", changed: start)
    let copy = try desk.file("whole", changed: start.addingTimeInterval(-3600))
    // The system asks whenever it is told that it may.
    var last = start
    for _ in 0..<9 {
      if case .item = try await desk.add("a.mp4", copy) { break }
      try same(desk.space.count("/uploads"), 0)
      guard let again = try await desk.folder.settle().again else { throw Broken(description: "forgotten") }
      (last, desk.clock.now) = (desk.clock.now, again)
    }
    try same(desk.space.live().count, 1)
    try check(last < start.addingTimeInterval(60), "it could have gone before")
    try check(desk.clock.now >= start.addingTimeInterval(60), "too early")
    try check(desk.clock.now <= start.addingTimeInterval(120), "too late")
  }
  test("a file that nobody writes into any more is named in the window after ten minutes") { place in
    let desk = try await Desk(place, [row("f", name: "old.mp4")])
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    func said() throws -> [String] {
      try desk.folder.board.state().problems.map { "\($0.name) \($0.code)" }.sorted()
    }
    let half = try desk.file("half")
    desk.live["f"] = try desk.lies("a.mp4", "half and more", changed: start)
    try same(try await desk.add("a.mp4", half), .trouble(.unfinished))
    try same(try await desk.edit("f", file: half), .trouble(.unfinished))
    // A film grows for an hour, and the other one has been forgotten.
    var live = half
    var grown = start
    for minute in 1...60 {
      grown = start.addingTimeInterval(TimeInterval(60 * minute))
      desk.clock.now = grown
      live = try desk.lies("a.mp4", String(repeating: "more", count: minute + 9), changed: grown)
      desk.live["f"] = live
      _ = try await desk.folder.settle()
      try same(try said(), [], "minute \(minute)")
    }
    desk.live["f"] = try desk.lies("old.mp4", "half and more", changed: grown)
    _ = try await desk.folder.settle()
    try await desk.open()
    desk.clock.now = grown.addingTimeInterval(599)
    _ = try await desk.folder.settle()
    try same(try said(), [])
    desk.clock.now = grown.addingTimeInterval(600)
    _ = try await desk.folder.settle()
    try same(try said(), ["a.mp4 STILL_OPEN", "old.mp4 STILL_OPEN"])
    for kind in Board.Kind.allCases { try same(try desk.folder.board.event(kind), nil, "no notice") }
    // It is closed, and now it waits for something else.
    desk.space.lose = cut
    try same(try await desk.add("a.mp4", live), .trouble(.unreachable))
    try same(try said(), ["old.mp4 STILL_OPEN"])
    // The program of the other one goes on, and forgets it again.
    desk.live["f"] = try desk.lies("old.mp4", "all of it", changed: desk.clock.now)
    _ = try await desk.folder.settle()
    try same(try said(), [])
    desk.clock.now.addTimeInterval(600)
    _ = try await desk.folder.settle()
    try same(try said(), ["old.mp4 STILL_OPEN"])
    // It is no longer there.
    desk.live["f"] = nil
    _ = try await desk.folder.settle()
    try same(try said(), [])
  }
  test("a file that goes up while the list is looked through does not wait any more") { place in
    let desk = try await Desk(place, [row("f", name: "old.mp4")])
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    let live = try desk.lies("old.mp4", "whole", changed: start)
    desk.live["f"] = live
    try same(try await desk.edit("f", file: live), .trouble(.unfinished))
    desk.clock.now = start.addingTimeInterval(10)
    // The system hands it over while it is asked for its place.
    var isSent = false
    desk.seeks = { _ in
      if isSent { return }
      isSent = true
      _ = try? await desk.edit("f", file: live)
    }
    _ = try await desk.folder.settle()
    try same(desk.space.live().first?["contentV"] as? String, try FileContent(of: live).id)
    try same(try desk.folder.outbox.unfinished(), [])
    // Nobody asks for it again.
    desk.clock.now.addTimeInterval(600)
    try same(try await desk.folder.settle(), .init())
    try same(try desk.folder.board.state().problems, [])
  }
  test("a file whose content is only in the space waits for nobody") { place in
    let desk = try await Desk(place, [row("f", name: "old.mp4")])
    let live = try desk.lies("old.mp4", "whole", changed: start)
    desk.live["f"] = live
    try desk.folder.outbox.watch(
      .init(item: "f", parent: nil, name: "old.mp4", look: Stillness.Look(live)!, since: start))
    desk.clock.now = start.addingTimeInterval(600)
    _ = try await desk.folder.settle()
    try same(try desk.folder.board.state().problems.map(\.code), ["STILL_OPEN"])
    // The system has made room, and it does that only with what the space has.
    desk.distant = ["old.mp4"]
    try check(try await desk.folder.settle().isNews)
    try same(try desk.folder.outbox.unfinished(), [])
    try same(try desk.folder.board.state().problems, [])
  }
  test("a server that answers with an error is not a missing network") { place in
    let desk = try await Desk(place, files(1))
    func isDown() throws -> Bool? { try desk.folder.board.state().isDown }
    desk.space.instead["/changes"] = [.refused(503, "BUSY", [:])]
    _ = try? await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .offline)
    try same(try isDown(), true)
    desk.space.lose = cut
    _ = try? await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .offline)
    try same(try isDown(), nil, "nothing answers")
    desk.space.instead["/changes"] = [.refused(500, "INTERNAL", [:])]
    desk.space.lose = { _, _ in nil }
    _ = try? await desk.folder.refresh()
    try same(try isDown(), true)
    _ = try await desk.folder.refresh()
    try same(try desk.folder.board.state().connection, .good)
    try same(try isDown(), nil)
  }
  test("ten seconds without a change finish a file") { place in
    let desk = try await Desk(place, [row("f")])
    let live = try desk.lies("a.mp4", "whole", changed: start)
    desk.live["f"] = live
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    desk.clock.now = start.addingTimeInterval(9)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    try same(try await desk.edit("f", file: live), .trouble(.unfinished))
    desk.clock.now = start.addingTimeInterval(10)
    _ = try shown(try await desk.add("a.mp4", live))
    _ = try shown(try await desk.edit("f", file: live))
    try same(desk.space.live().count, 2)
  }
  test("a file with a time from the future is watched from the first look on") { place in
    let desk = try await Desk(place)
    let live = try desk.lies("a.mp4", "whole", changed: start.addingTimeInterval(400 * day))
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    desk.clock.now = start.addingTimeInterval(9)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    try await desk.open()
    desk.clock.now = start.addingTimeInterval(10)
    _ = try shown(try await desk.add("a.mp4", live))
  }
  test("the system is told when a file is finished, also after a restart") { place in
    let desk = try await Desk(place)
    try same(try await desk.folder.settle(), .init(isNews: true), "a new process always tells it")
    try same(try await desk.folder.settle(), .init())
    let live = try desk.lies("a.mp4", "half", changed: start)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    try same(try await desk.folder.settle(), .init(again: start.addingTimeInterval(10)))
    try await desk.open()
    _ = try await desk.folder.settle()
    // The program goes on.
    let more = start.addingTimeInterval(8)
    _ = try desk.lies("a.mp4", "half and more", changed: more)
    desk.clock.now = start.addingTimeInterval(10)
    try same(try await desk.folder.settle(), .init(again: more.addingTimeInterval(10)))
    desk.clock.now = more.addingTimeInterval(10)
    let told = try await desk.folder.settle()
    try check(told.isNews)
    // It has the file open still, and the system brings the old copy. It is told less and less often.
    var pauses: [TimeInterval] = []
    var last = desk.clock.now
    for _ in 0..<5 {
      try same(try await desk.add("a.mp4", desk.file("half")), .trouble(.unfinished))
      guard let again = try await desk.folder.settle().again else { throw Broken(description: "forgotten") }
      pauses.append(again.timeIntervalSince(last))
      (last, desk.clock.now) = (again, again)
      try check(try await desk.folder.settle().isNews)
    }
    try same(pauses, [10, 20, 40, 60, 60])
    // It is no longer there, and nobody waits for it.
    try FileManager.default.removeItem(at: live)
    try check(try await desk.folder.settle().isNews)
    try same(try await desk.folder.settle(), .init())
  }
  test("a clock that was set back does not keep a file waiting") { place in
    let desk = try await Desk(place)
    let live = try desk.lies("a.mp4", "whole", changed: start)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    desk.clock.now = start.addingTimeInterval(-day)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    try same(try desk.folder.outbox.unfinished().map(\.since), [desk.clock.now])
    desk.clock.now = start.addingTimeInterval(10 - day)
    _ = try shown(try await desk.add("a.mp4", live))
  }
}

/// `f0` lies in the trash of this Mac without its content, and Soty has erased it. Also the version it had.
private func erasedDesk() async throws -> (Desk, String) {
  let place = try Place()
  let mine = try place.content("mine").id
  let desk = try await Desk(place, files(9) + [row("f0", contentV: mine).merging(["size": 4]) { $1 }])
  try await desk.throwAway("f0")
  desk.space.erase("f0")
  try await desk.hear()
  return (desk, mine)
}

// What changes -----------------------------------------------------------------------------------------

/// `f0` and `f1` in `d`, `f2` in `e` in `d`, and the empty `v` in `e`. `d` lies in the trash of this Mac, and Soty has
/// erased all of them. `isHeard`: this Mac knows of that. `isLost`: the system could not say where the files are, or
/// where some of them are.
private func awayDesk(isHeard: Bool = true, isLost: Bool = false, lost: Set<String> = []) async throws -> Desk {
  let folders = [row("d", "folder"), row("e", in: "d", "folder"), row("v", in: "e", "folder"), row("g", "folder")]
  let desk = try await Desk(
    try Place(), folders + files(2, in: "d") + [row("f2", in: "e")] + files(9, prefix: "h"))
  for id in ids(0..<3) {
    try desk.folder.outbox.setBase(of: id, to: "v1")
    desk.live[id] = isLost || lost.contains(id) ? nil : try desk.lies(id, id, in: ".Trash")
  }
  try await desk.throwAway("d")
  for id in ids(0..<3) + ["v", "e", "d"] { desk.space.erase(id) }
  if isHeard { _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en)) }
  return desk
}
private let homes = ["d": "root", "e": "d", "v": "e", "f0": "d", "f1": "d", "f2": "e"]
extension Desk {
  func putBackAll(as name: String = "d") throws {
    try putBack(["d": name, "e": "\(name)/e", "v": "\(name)/e/v"], ["f0": name, "f1": name, "f2": "\(name)/e"])
  }
  /// What the system asks after that. `known`: the numbers it has heard. It says where something lies now, and asks for
  /// what waits here without having seen a change.
  func comesBack(_ id: String, _ known: [String: String] = [:], isMoved: Bool = true) async throws -> SpaceItem {
    let home = homes[id]!
    let reply = try await edit(
      id, parent: isMoved ? known[home] ?? home : nil, home: known[home] ?? home, isFromTrash: id == "d",
      isFolder: !id.hasPrefix("f"))
    return try shown(reply)
  }
}
private func permutations(_ all: [String]) -> [[String]] {
  if all.count < 2 { return [all] }
  return all.flatMap { one in permutations(all.filter { $0 != one }).map { [one] + $0 } }
}
private func comesBackInAnyOrder(isHeard: Bool) async throws {
  let whole = ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"]
  for order in permutations(["d", "e", "f0", "f2"]) {
    let what = "\(order)"
    let desk = try await awayDesk(isHeard: isHeard)
    try desk.putBackAll()
    var since = try desk.folder.anchor()!.text
    var known: [String: String] = [:]
    var left = Set(ids(0..<3))
    func comes(_ id: String, isMoved: Bool) async throws {
      known[id] = try await desk.comesBack(id, known, isMoved: isMoved).id
      // Not yet: this Mac has not heard that the space has none of it.
      if known[id] != id { left.remove(id) }
      let news = try await desk.folder.changes(since: since, Phrases(.en))!
      since = news.next.text
      let held = left.union(left.map { homes[$0]! })
      try same(news.gone.filter { held.contains($0) && known[$0] ?? $0 == $0 }, [], what)
    }
    for id in order { try await comes(id, isMoved: true) }
    // What waits here still.
    try same(try desk.folder.owed(), left, what)
    for id in left.sorted() { try await comes(id, isMoved: false) }
    try same(desk.tree(), whole, what)
    for id in ids(0..<3) {
      try same(desk.space.rows[known[id]!]?["contentV"] as? String, try desk.place.content(id).id, what)
    }
    try same(try desk.folder.outbox.binned(), [], what)
    try same(try desk.folder.notGone(), [], what)
    try same(try desk.folder.board.state().problems, [], what)
    // The system has not heard the answers.
    try await desk.open()
    for id in order {
      let again = try await desk.comesBack(id)
      try same([again.name, desk.space.state(again.id)], [id, "active"], what)
    }
    try same(desk.tree(), whole, what)
  }
}

/// A file that Soty has erased while its folder lay in the trash of this Mac, and the folder is back. `in`: it lay in one
/// that was erased with it. With the last news.
private func leftDesk(in between: String? = nil, isAtOnce: Bool = false) async throws -> (Desk, News) {
  let above = between.map { [row($0, in: "d", "folder")] } ?? []
  let desk = try await Desk(
    try Place(), [row("d", "folder"), row("g", "folder")] + above + files(1, in: between ?? "d") + files(9, prefix: "h"))
  let words = Phrases(.en)
  try desk.folder.outbox.setBase(of: "f0", to: "v1")
  desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
  try await desk.throwAway("d")
  var since = try desk.folder.anchor()!.text
  for id in [between, "f0"].compactMap({ $0 }) { desk.space.erase(id) }
  if !isAtOnce { since = try await desk.folder.changes(since: since, words)!.next.text }
  desk.live["f0"] = try desk.lies("f0", "last")
  desk.space.change("d", ["state": "active"])
  return (desk, try await desk.folder.changes(since: since, words)!)
}

/// `f0` in `d` in `e` in `p`. They were erased while `p` lay in the trash of this Mac, so the news passed their numbers
/// over; `p` is back, and the last copy holds the two folders above it.
private func deepDesk() async throws -> (Desk, since: String) {
  let folders = [row("p", "folder"), row("e", in: "p", "folder"), row("d", in: "e", "folder"), row("g", "folder")]
  let desk = try await Desk(try Place(), folders + files(1, in: "d") + files(9, prefix: "h"))
  let words = Phrases(.en)
  try desk.folder.outbox.setBase(of: "f0", to: "v1")
  desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
  try await desk.throwAway("p")
  let before = try desk.folder.anchor()!.text
  for id in ["f0", "d", "e"] { desk.space.erase(id) }
  let since = try await desk.folder.changes(since: before, words)!.next.text
  desk.live["f0"] = try desk.lies("f0", "last")
  desk.space.change("p", ["state": "active"])
  let news = try await desk.folder.changes(since: since, words)!
  try same(news.gone, [])
  try same(try desk.folder.notGone(), ["f0", "d", "e"])
  return (desk, news.next.text)
}

private func changeTests() {
  test("a change made from an old version comes beside the new one") { place in
    let rows = [row("f", name: "a.mp4"), row("c", "catalog", name: "Catalogue")]
    let desk = try await Desk(place, rows)
    desk.space.catalogs = ["c": ["f"]]
    desk.space.change("c", [:])
    try await desk.hear()
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    desk.space.change("f", ["contentV": "v2"])
    let reply = try await desk.edit("f", file: desk.file("mine"), base: "v1")
    guard case .item(let item, true) = reply else { throw Broken(description: "\(reply)") }
    try same(item.contentV, "v2", "that of somebody else stays")
    try same(desk.space.live().count, 2)
    try same(try desk.folder.outbox.base(of: "f"), nil, "nobody knows what the next change is made from")
    let told = try desk.folder.board.event(.replaced)?.entries.first
    try same(told?.reason, .inUse(["Catalogue"]))
    try same(told?.newItem.flatMap { desk.space.name($0) }, "a 2.mp4")
  }
  test("the windows of a file are made in both languages") { place in
    let rows = [row("d", "folder", name: "Films"), row("f", in: "d"), row("c", in: "d", "catalog", name: "А. Б")]
    let desk = try await Desk(place, rows)
    desk.space.catalogs = ["c": ["f"]]
    desk.space.change("c", [:])
    try await desk.hear()
    for id in ["f", "c", "d"] {
      let ukrainian = try await desk.folder.face(of: id, Phrases(.uk))!
      let english = try await desk.folder.face(of: id, Phrases(.en))!
      try check(ukrainian.warning?.contains("ідео") == true || id == "c", "\(ukrainian)")
      try check(ukrainian.warning != english.warning, id)
      try same([ukrainian.otherWarning, english.otherWarning], [english.warning, ukrainian.warning], id)
      // The version is what the system compares, and it has no language.
      try same(ukrainian.version, english.version, id)
    }
  }
  test("what the space refused and has then laid beside is not owed any more") { place in
    let desk = try await Desk(place, [row("f", name: "a.mp4")])
    desk.live["f"] = try desk.lies("a.mp4", "mine")
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    try desk.folder.outbox.fallsBehind("f")
    desk.space.change("f", ["contentV": "v2"])
    guard case .item(let item, true) = try await desk.edit("f", parent: "root", isFromTrash: true) else {
      throw Broken(description: "the content of the other one is not brought")
    }
    try same(item.contentV, "v2")
    try same(desk.space.live().count, 2)
    try same(try desk.folder.owed(), [])
  }
  test("after an unknown base a change lies beside") { place in
    let desk = try await Desk(place, [row("f", name: "a.mp4")])
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    // The system had another version on the disk than the one that was written down.
    guard case .item(_, true) = try await desk.edit("f", file: desk.file("mine"), base: "v0") else {
      throw Broken(description: "the content of the other one is not brought")
    }
    try same(desk.space.live().count, 2)
  }
  test("the same bytes are not a change") { place in
    let mine = try place.content("mine").id
    let desk = try await Desk(place, [row("f", contentV: mine), row("g")])
    try same(try await desk.edit("f", file: desk.file("mine")), .item(shown(try await desk.edit("f")), fetch: false))
    // It was only opened and saved, and somebody else has changed it meanwhile.
    try desk.folder.outbox.setBase(of: "g", to: mine)
    guard case .item(_, true) = try await desk.edit("g", file: desk.file("mine"), base: mine) else {
      throw Broken(description: "the new one does not come")
    }
    try same(desk.space.count("/uploads"), 0)
  }
  test("what was written into an erased file comes as a new one") { place in
    let desk = try await Desk(place, [row("f", name: "a.mp4")])
    desk.space.erase("f")
    try await desk.hear()
    try same(try await desk.edit("f", name: "b.mp4"), .noSuchItem)
    let new = try shown(try await desk.edit("f", name: "b.mp4", file: desk.file("mine")))
    try check(new.id != "f")
    try same(new.contentV, try place.content("mine").id)
    try same(desk.space.live().count, 1)
  }
  test("what was written into a file that somebody erases at that moment comes once") { place in
    let desk = try await Desk(place, [row("f", name: "a.mp4")])
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    try desk.folder.outbox.fallsBehind("f")
    desk.space.erase("f")
    let reply = try await desk.edit("f", file: desk.file("mine"), base: "v1", home: "root")
    try same(try desk.folder.outbox.behind(), [], "nobody is to look for it any more")
    let copy = try shown(reply)
    try same(copy.contentV, try place.content("mine").id)
    try same(reply, .item(copy, fetch: false))
    try same(try desk.folder.outbox.count(), 0)
    // The system has not heard the answer, and the journal says now that the file is gone.
    try await desk.hear()
    try same(try shown(try await desk.edit("f", file: desk.file("mine"), base: "v1")).id, copy.id)
    try same(desk.space.live().count, 1)
  }
  test("what was laid beside an erased file comes once, also when the list has a hole just then") { place in
    let desk = try await Desk(place, [row("f", name: "a.mp4")])
    try desk.folder.outbox.setBase(of: "f", to: "v1")
    desk.space.erase("f")
    desk.space.instead["/changes"] = Array(repeating: .refused(503, "BUSY", [:]), count: 9)
    let cutOff = try await desk.edit("f", file: desk.file("mine"), base: "v1", home: "root")
    guard case .trouble = cutOff else { return try check(false, "\(cutOff)") }
    try same(desk.space.live().count, 1, "the space has it")
    desk.space.instead = [:]
    desk.clock.now.addTimeInterval(60)
    try await desk.hear()
    let copy = try shown(try await desk.edit("f", file: desk.file("mine"), base: "v1", home: "root"))
    try same(desk.space.live().compactMap { $0["id"] as? String }, [copy.id])
  }
  test("a file taken out of the trash after Soty has erased it comes as a new one") { _ in
    // The journal has said it before, or the server says it only now.
    for isHeard in [true, false] {
      let desk = try await Desk(try Place(), files(9))
      try await desk.throwAway("f0")
      desk.space.erase("f0")
      if isHeard { try await desk.hear() }
      // Another name of the system in its trash is not a way back.
      try same(try shown(try await desk.edit("f0", home: "")).id, "f0")
      try same(desk.space.live().count, 8)
      desk.live["f0"] = try desk.lies("f0", "mine")
      let new = try shown(try await desk.edit("f0", parent: "root"))
      try check(new.id != "f0", "\(isHeard)")
      try same(new.contentV, try desk.place.content("mine").id)
      try same(try desk.folder.outbox.binned(), [])
      try same(try desk.folder.board.state().problems, [])
      // The system has not heard the answer.
      try await desk.open()
      try same(try shown(try await desk.edit("f0", parent: "root")).id, new.id)
      try same(desk.space.live().count, 9)
    }
  }
  test("what nobody has the content of any more stays with an error, and is never said to be gone") { _ in
    for isHeard in [true, false] {
      let desk = try await Desk(try Place(), files(9))
      try await desk.throwAway("f0")
      desk.space.erase("f0")
      if isHeard { try await desk.hear() }
      for _ in 0..<2 { try same(try await desk.edit("f0", parent: "root"), .trouble(.refused("GONE"))) }
      let file = try desk.lies("f0", "mine")
      desk.live["f0"] = file
      desk.distant = ["f0"]
      try same(try await desk.edit("f0", parent: "root"), .trouble(.refused("GONE")), "the system would ask for it")
      try same(desk.space.count("/uploads"), 0, "without its size the space cannot be asked")
      try same(try desk.folder.board.state().problems.map(\.code), ["GONE"])
      desk.distant = []
      _ = try shown(try await desk.edit("f0", parent: "root"))
      try same(try desk.folder.board.state().problems, [])
    }
    let folder = try Place().file("folder")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try check(!Stillness.isHere(folder))
    try check(!Stillness.isHere(folder.appendingPathComponent("nothing")))
  }
  test("what Soty has erased comes back out of it, without a byte from here") { _ in
    for isInFolder in [true, false] {
      let (desk, mine) = try await erasedDesk()
      desk.space.erased = [mine: 4]
      if isInFolder {
        desk.live["f0"] = try desk.lies("f0", "")
        desk.distant = ["f0"]
      }
      try same(try shown(try await desk.edit("f0", home: "")).id, "f0")
      try same(desk.space.count("/uploads"), 0, "in the trash nobody needs it")
      guard let thrown = try desk.folder.outbox.inBin("f0") else { throw Broken(description: "no row") }
      let reply = try await desk.edit("f0", name: "b.mp4", parent: "root")
      let new = try shown(reply)
      try same(reply, .item(new, fetch: false))
      try check(new.id != "f0")
      try same([new.contentV, new.name], [mine, "b.mp4"])
      try same(desk.space.puts, 0)
      try same(try desk.folder.outbox.base(of: new.id), nil, "it is not on this disk")
      try same(try desk.folder.outbox.binned(), [])
      try same(try desk.folder.board.state().problems, [])
      // The system has not heard the answer, and the process ended before the file had left the trash.
      for isEarly in [false, true] {
        if isEarly { try desk.folder.outbox.bin(thrown, as: "f0") }
        try await desk.open()
        try same(try shown(try await desk.edit("f0", name: "b.mp4", parent: "root")).id, new.id)
      }
      try same(desk.space.live().count, 9)
      try same(desk.space.count("/uploads"), 1)
    }
  }
  test("what comes back out of Soty comes once, though its answer was lost") { _ in
    let (desk, mine) = try await erasedDesk()
    desk.space.erased = [mine: 4]
    desk.space.lose = { _, asked in asked.path == "/uploads" ? .answer : nil }
    try same(try await desk.edit("f0", parent: "root"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    try await desk.open()
    try same(try shown(try await desk.edit("f0", parent: "root")).contentV, mine)
    try same(desk.space.live().count, 9)
  }
  test("what comes back out of Soty needs room there") { _ in
    let (desk, mine) = try await erasedDesk()
    desk.space.erased = [mine: 4]
    desk.space.isFull = true
    try same(try await desk.edit("f0", parent: "root"), .trouble(.room))
    try same(try desk.folder.board.state().problems.map(\.code), ["QUOTA"])
    desk.space.isFull = false
    _ = try await desk.folder.tidy()
    try same(try shown(try await desk.edit("f0", parent: "root")).contentV, mine)
    try same(try desk.folder.board.state().problems, [])
  }
  test("what Soty has not any more is asked for once, and no room is kept for it") { _ in
    let (desk, _) = try await erasedDesk()
    for _ in 0..<2 { try same(try await desk.edit("f0", parent: "root"), .trouble(.refused("GONE"))) }
    try same(desk.space.uploads.values.map(\.isOver), [true])
    try same(try desk.folder.outbox.count(), 0)
    try same(try desk.folder.board.state().problems.map(\.code), ["GONE"])
    try same(try desk.folder.outbox.binned(), ["f0"])
    // It was on this disk after all.
    desk.live["f0"] = try desk.lies("f0", "mine")
    _ = try shown(try await desk.edit("f0", parent: "root"))
    try same(desk.space.live().count, 9)
  }
  test("an older version does not come out of Soty for the one it has refused") { _ in
    let (desk, mine) = try await erasedDesk()
    desk.space.erased = [mine: 4]
    try desk.folder.outbox.fallsBehind("f0")
    try same(try await desk.edit("f0", parent: "root"), .trouble(.refused("GONE")))
    try same(desk.space.count("/uploads"), 0)
  }
  test("a file that others threw away and Soty has erased is kept by whoever puts it somewhere") { place in
    let desk = try await Desk(place, files(9))
    desk.space.change("f0", ["state": "trashed"])
    try await desk.hear()
    desk.space.erase("f0")
    desk.live["f0"] = try desk.lies("f0", "mine")
    desk.space.lose = { _, asked in asked.path == "/uploads" ? .request : nil }
    try same(try await desk.edit("f0", parent: "root"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    try await desk.open()
    let new = try shown(try await desk.edit("f0", parent: "root"))
    try same(new.contentV, try place.content("mine").id)
  }
  test("the system itself knows what lay in its trash when nothing else does") { place in
    let desk = try await Desk(place, files(9))
    desk.space.erase("f0")
    try await desk.hear()
    try same(try await desk.edit("f0", home: "", isFromTrash: true), .trouble(.waits), "it lies there still")
    try same(desk.space.live().count, 8)
    desk.live["f0"] = try desk.lies("f0", "mine")
    try same(
      try shown(try await desk.edit("f0", parent: "root", isFromTrash: true)).contentV, try place.content("mine").id)
  }
  test("of two new names the one that came first stays") { place in
    let desk = try await Desk(place, [row("f")])
    desk.space.change("f", ["name": "theirs", "metaV": 2])
    try same(try shown(try await desk.edit("f", name: "mine")).name, "theirs")
    try same(desk.space.name("f"), "theirs")
    try same(try shown(try await desk.edit("f", name: "mine")).name, "mine", "the next time it is meant")
  }
  test("a file moved onto another one takes its name when that one is gone") { place in
    let desk = try await Desk(place, [row("old", name: "a.mp4"), row("new", name: "b.mp4")])
    try await desk.remove(["old"], .erase)
    desk.meanwhile = { _ = try await desk.folder.settle() }
    try same(try shown(try await desk.edit("new", name: "a.mp4", parent: "root")).name, "a.mp4")
    try same(desk.space.state("old"), "trashed")
    try same(try desk.folder.board.event(.replaced), nil)
  }
  test("a file waits as long as the server may take for the one it replaces") { place in
    let desk = try await Desk(place, [row("old", name: "a.mp4"), row("new", name: "b.mp4")])
    try await desk.remove(["old"], .erase)
    let done = desk.clock.now.addingTimeInterval(40)
    desk.meanwhile = { if desk.clock.now >= done { _ = try await desk.folder.settle() } }
    try same(try shown(try await desk.edit("new", name: "a.mp4", parent: "root")).name, "a.mp4")
  }
  test("a new file in the place of the video of a catalogue is told about once") { place in
    let rows = [
      row("old", name: "a.mp4"), row("new", name: "b.mp4"), row("c", "catalog", name: "Catalogue")
    ]
    let desk = try await Desk(place, rows)
    desk.space.catalogs = ["c": ["old"]]
    try await desk.remove(["old"], .erase)
    var early: [String] = []
    desk.meanwhile = {
      _ = try await desk.folder.settle()
      early += try desk.folder.board.event(.returned)?.entries.map(\.item) ?? []
    }
    try same(try shown(try await desk.edit("new", name: "a.mp4", parent: "root")).name, "a 2.mp4")
    try same(early, [], "not even until the new one has its name")
    try same(desk.space.state("old"), "active")
    let entry = Board.Entry(
      item: "old", name: "a.mp4", reason: .inUse(["Catalogue"]), newItem: "new", newName: "a 2.mp4", number: 1)
    try same(try desk.folder.board.event(.replaced)?.entries, [entry])
    try same(try desk.folder.board.event(.returned), nil, "one notice and not two")
    let reply = try await desk.remove(["old"], .erase)[0]
    try same(reply, .back(try shown(try await desk.edit("old")), .rejection))
  }
  test("a file that comes later is not the one that replaces") { place in
    let rows = [row("old", name: "a.mp4"), row("c", "catalog", name: "Catalogue")]
    let desk = try await Desk(place, rows)
    desk.space.catalogs = ["c": ["old"]]
    try await desk.remove(["old"])
    desk.clock.now.addTimeInterval(Outbox.replacing + 1)
    _ = try await desk.folder.settle()
    _ = try shown(try await desk.add("a.mp4", desk.file("one")))
    try same(try desk.folder.board.event(.replaced), nil)
    try same(try desk.folder.board.event(.returned)?.entries.map(\.item), ["old"])
  }
  test("when the new file does not come after all, the old one is told about alone") { place in
    let rows = [row("old", name: "a.mp4"), row("c", "catalog", name: "Catalogue")]
    let desk = try await Desk(place, rows)
    desk.space.catalogs = ["c": ["old"]]
    try await desk.remove(["old"])
    desk.meanwhile = { _ = try await desk.folder.settle() }
    desk.space.instead["/uploads"] = [.refused(409, "TOO_LARGE", ["max": 1])]
    try same(try await desk.add("a.mp4", desk.file("one")), .trouble(.room))
    try same(try desk.folder.board.event(.replaced), nil)
    try same(try desk.folder.board.event(.returned)?.entries.map(\.reason), [.inUse(["Catalogue"])])
  }
  test("the content of a file comes with the version it is") { place in
    let version = try place.content("whole").id
    let desk = try await Desk(place, [row("f", contentV: version), row("c", "catalog", name: "C"), row("g")])
    let site = URL(string: "https://soty.test/team/s")
    let folder = place.file("temporary")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
    let (file, item) = try await desk.folder.content(of: "f", into: folder, loader: storage, site: site)
    try same(try String(contentsOf: file, encoding: .utf8), "whole")
    try same(item.id, "f")
    try same(try desk.folder.outbox.base(of: "f"), version)
    let catalog = try await desk.folder.content(of: "c", into: folder, loader: storage, site: site).0
    try same(try String(contentsOf: catalog, encoding: .utf8), "https://soty.test/team/s?updater=1&catalog=c\n")
    try same(desk.space.count("/download"), 1, "a catalogue is made here")
    desk.space.erase("g")
    let error = try await failure {
      _ = try await desk.folder.content(of: "g", into: folder, loader: storage, site: site)
    }
    try same(error as? SpaceFolder.Ending, .gone)
    try same(try desk.folder.mirror.item("g"), nil)
  }
}

// What goes --------------------------------------------------------------------------------------------

private func vanishTests() {
  test("what was written last goes to the server before the file goes to the trash") { place in
    let desk = try await Desk(place, files(200))
    func bin(_ text: String) async throws -> SpaceFolder.Reply {
      try await desk.folder.bin(
        .init(id: "f0", file: desk.file(text), base: "v1", savedAt: start, home: (parent: "", name: "f0")))
    }
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try same(try await bin("last"), .trouble(.waits))
    try same(desk.space.rows["f0"]?["contentV"] as? String, try place.content("last").id)
    try check(desk.isLive(["f0"]))
    try await desk.settle()
    try same(desk.space.state("f0"), "trashed")
    // The system asks again with all it had to say.
    let uploads = desk.space.count("/uploads")
    _ = try shown(try await bin("last"))
    try same(desk.space.count("/uploads"), uploads)
    try same(desk.space.state("f0"), "trashed")
  }
  test("the version of somebody else does not go to the trash with the person's own") { place in
    let desk = try await Desk(place, files(200))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.space.change("f0", ["contentV": "v2"])
    try await desk.hear()
    let edit = SpaceFolder.Edit(
      id: "f0", file: try desk.file("mine"), base: "v1", savedAt: start, home: (parent: "", name: "f0"))
    try same(try await desk.folder.bin(edit), .trouble(.waits))
    try await desk.settle()
    try check(desk.isLive(["f0"]))
    try same(desk.space.rows["f0"]?["contentV"] as? String, "v2")
  }
  test("a file is not thrown away before its last content has left") { place in
    let desk = try await Desk(place, files(200))
    desk.space.lose = cut
    let edit = SpaceFolder.Edit(
      id: "f0", file: try desk.file("last"), base: "v1", savedAt: start, home: (parent: "", name: "f0"))
    try same(try await desk.folder.bin(edit), .trouble(.unreachable))
    try same(try desk.folder.deletions.entries().count, 0)
  }
  test("a file whose content the space refuses goes to the trash all the same") { _ in
    for why in ["QUOTA", "TOO_LARGE", "UNKNOWN"] {
      let desk = try await Desk(try Place(), files(200))
      desk.space.instead["/uploads"] = [.refused(409, why)]
      let edit = SpaceFolder.Edit(
        id: "f0", file: try desk.file("last"), base: "v1", savedAt: start, home: (parent: "", name: "f0"))
      try same(try await desk.folder.bin(edit), .trouble(.waits), why)
      try await desk.settle()
      try same(desk.space.state("f0"), "trashed", why)
      _ = try shown(try await desk.folder.bin(edit))
      try same(try desk.folder.board.state().problems, [], why)
    }
  }
  test("what the space refused before the deletion is sent when the file is put back") { _ in
    for isThereRoom in [true, false] {
      let desk = try await Desk(try Place(), files(200))
      let last = try desk.lies("f0", "last")
      desk.live["f0"] = last
      desk.space.room = 0
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      let edit = SpaceFolder.Edit(
        id: "f0", file: try desk.file("last"), base: "v1", savedAt: start, home: (parent: "root", name: "f0"))
      try check(try desk.folder.mayLetGo("f0"))
      desk.live["f0"] = desk.place.file(".Trash/f0")
      try same(try await desk.folder.bin(edit), .trouble(.waits))
      try check(try !desk.folder.mayLetGo("f0"), "this copy is the only one")
      try same(try desk.folder.owed(), [], "it is leaving")
      try await desk.settle()
      let thrown = try await desk.folder.bin(edit)
      try same(try shown(thrown).state, .trashed)
      try same(try desk.folder.owesContent(thrown), false, "in the trash nobody waits for it")
      try same(try desk.folder.owed(), [])
      try same(try desk.folder.board.state().problems, [])

      // ⌘Z, and the system says nothing of a content.
      desk.live["f0"] = last
      if isThereRoom { desk.space.room = nil }
      let back = try await desk.edit("f0", parent: "root", isFromTrash: true)
      try same(try shown(back).state, .active, "back for all, and the system is not told of an error at the place")
      try same(try desk.folder.owesContent(back), !isThereRoom)
      try same(try desk.folder.owed(), isThereRoom ? [] : ["f0"])
      try same(try desk.folder.mayLetGo("f0"), isThereRoom)
      try same(try desk.folder.board.state().problems.map(\.code), isThereRoom ? [] : ["QUOTA"])
      try await desk.open()
      desk.space.room = nil
      try await desk.folder.tidy()
      if !isThereRoom { _ = try shown(try await desk.edit("f0", file: last, base: "v1")) }
      try same(try desk.folder.mirror.item("f0")?.contentV, try desk.place.content("last").id)
      try same(try desk.folder.board.state().problems, [])
      try same(try desk.folder.owed(), [])
      try check(try desk.folder.mayLetGo("f0"))
      let asked = desk.space.count("/uploads")
      _ = try shown(try await desk.edit("f0", parent: "root"))
      try same(desk.space.count("/uploads"), asked, "once is enough")
    }
  }
  test("the last copy is not for the system to empty, from the trash until the space has it again") { place in
    let desk = try await Desk(place, files(3))
    let words = Phrases(.en)
    for id in ids(0..<3) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    func hold(_ id: String) async throws -> Face.Hold? { try await desk.folder.face(of: id, words)?.hold }
    try same(try await hold("f0"), .asFolder, "the space can bring it again")
    let before = try desk.folder.anchor()!.text
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")

    try same(try await desk.remove(["f0"]), [.trouble(.waits)])
    try await desk.settle()
    let thrown = try shown(try await desk.remove(["f0"])[0])
    let face = try desk.folder.face(thrown, words)
    try same(face.hold, .stays, "the system hears it with the answer that takes the file into the trash")
    try check(Face.isFromTrash(face.version))
    let news = try await desk.folder.changes(since: before, words)
    try same(news?.changed.first { $0.item.id == "f0" }?.hold, .stays)
    try same(news?.changed.contains { $0.item.id == "f1" }, false, "the others are left alone")

    // Soty erases it, and the person puts it back without a connection.
    desk.space.erase("f0")
    try await desk.hear()
    try same(try await hold("f0"), .stays)
    try desk.folder.keep(["root"], false)
    try same(try await hold("f0"), .stays, "«Звільнити місце» is no reason")
    try same(try await hold("f1"), .mayGo)
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.lose = cut
    try same(try await desk.edit("f0", parent: "root", isFromTrash: true), .trouble(.unreachable))
    try await desk.open()
    try same(try await hold("f0"), .stays)
    try check(try !desk.folder.mayLetGo("f0"))
    desk.space.lose = { _, _ in nil }
    let back = try shown(try await desk.edit("f0", parent: "root", isFromTrash: true))
    try check(back.id != "f0")
    try same(try desk.folder.face(back, words).hold, .mayGo, "now the space has it")
    try check(try desk.folder.mayLetGo(back.id))
  }
  test("a file that is in the space again is like all the others, and the system hears it") { place in
    let desk = try await Desk(place, files(2))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try await desk.throwAway("f0")
    let thrown = try await desk.folder.face(of: "f0", words)!
    try same(thrown.hold, .stays, "nobody knows whether its content is here")
    let since = try desk.folder.anchor()!.text
    desk.space.change("f0", ["state": "active"])
    let news = try await desk.folder.changes(since: since, words)
    let back = news?.changed.first { $0.item.id == "f0" }
    try same(back?.hold, .asFolder)
    try check(back?.version != thrown.version)
    try await desk.hear()
    try await desk.throwAway("f0")
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays, "and once more")
  }
  test("what the system brings for the trash is kept from then on, and nobody looks for it yet") { place in
    let version = try place.content("whole").id
    let desk = try await Desk(place, [row("d", "folder"), row("f0", in: "d", contentV: version), row("f1", contentV: version)])
    let words = Phrases(.en)
    for id in ["f0", "f1"] {
      try desk.folder.outbox.setBase(of: id, to: version)
      desk.live[id] = try desk.lies(id, "", in: ".Trash")
      desk.distant.insert(id)
    }
    try await desk.throwAway("d")
    try await desk.throwAway("f1")
    let before = try desk.folder.anchor()!.text
    _ = try await desk.folder.changes(since: before, words)
    let folder = place.file("temporary")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for id in ["f0", "f1"] {
      try same(try await desk.folder.face(of: id, words)?.hold, .asFolder, "\(id): there is nothing to keep")
      let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
      let (_, item) = try await desk.folder.content(of: id, into: folder, loader: storage, site: nil)
      try same(try desk.folder.face(item, words).hold, .stays, "\(id): the system hears it with the content")
      try same(try await desk.folder.face(of: id, words)?.hold, .stays)
    }
    // Soty erases one that is to be loaded.
    desk.space.erase("f1")
    let error = try await failure {
      _ = try await desk.folder.content(of: "f1", into: folder, loader: Storage([]), site: nil)
    }
    try same(error as? SpaceFolder.Trouble, .waits, "«gone» would take it out of the trash")
  }
  test("a new list of the space takes nothing out of the trash of this Mac") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", in: "d", "folder")] + files(2, in: "e") + files(2, prefix: "g"))
    let words = Phrases(.en)
    for id in ["f0", "g0"] {
      try desk.folder.outbox.setBase(of: id, to: "v1")
      desk.live[id] = try desk.lies(id, "last", in: ".Trash")
    }
    try await desk.throwAway("d")
    try await desk.throwAway("g0")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
    let told = try await desk.folder.face(of: "f0", words)
    for id in ["d", "e", "f0", "f1", "g0"] { desk.space.erase(id) }
    desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
    try await desk.hear()
    try same(try desk.folder.mirror.way("f0"), ["f0"], "the list names it no more")
    try await desk.open()
    let since = try desk.folder.anchor()!.text
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    for id in ["f0", "g0"] { try same(try await desk.folder.face(of: id, words)?.hold, .stays, id) }
    try same(try desk.folder.owed(), [], "they lie in the trash")
    let face = try await desk.folder.face(of: "f0", words)
    try same(face?.item.parentId, "e")
    try same(face?.contentVersion, told?.contentVersion)
    // The system reads everything anew.
    let all = try await desk.folder.list(.workingSet, after: "", words).faces
    try same(all.filter { $0.hold == .stays }.map(\.item.id), ["f0", "g0"])
    // The person empties the trash.
    try await desk.remove(["f0"], .erase)
    try same(try await desk.folder.list(.workingSet, after: "", words).faces.map(\.item.id), ["g0"])
    _ = try await desk.folder.remove("g0", named: "g0", .erase, base: nil, fromTrash: true)
    try await desk.folder.keepLastCopies()
    try same(try await desk.folder.list(.workingSet, after: "", words).faces.map(\.item.id), [])
    try same(try desk.folder.outbox.downloaded(after: "", limit: 9), [], "neither is on this disk")
  }
  test("a file that went to the trash before its folder lies there by itself") { place in
    let version = try place.content("whole").id
    let desk = try await Desk(place, [row("d", "folder"), row("f0", in: "d", contentV: version)])
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: version)
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.remove(["f0"])
    // The folder goes on another computer, and the deletion of the file has not left this one.
    desk.space.change("d", ["state": "trashed"])
    let before = try desk.folder.anchor()!.text
    try await desk.hear()
    let thrown = try shown(try await desk.folder.remove("f0", named: "f0 08.00.00", .trash, base: nil))
    try same(thrown.state, .trashed)
    let news = try await desk.folder.changes(since: before, words)
    for face in [news?.changed.first { $0.item.id == "f0" }, try await desk.folder.face(of: "f0", words)] {
      try same(face?.item.state, .trashed, "it would go back into the folder")
      try same(face?.hold, .stays)
      try check(Face.isFromTrash(face?.version ?? ""))
    }
    try same(try desk.folder.trash(words).map(\.item.id), ["f0"])
    try same(try shown(try await desk.edit("f0")).state, .trashed)
    let folder = place.file("temporary")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
    let (_, item) = try await desk.folder.content(of: "f0", into: folder, loader: storage, site: nil)
    try same(item.state, .trashed)
    try same(item.contentV, version)
  }
  test("a folder that somebody else has thrown away as well is looked into with the answer") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(2, in: "d"))
    let words = Phrases(.en)
    for id in ids(0..<2) {
      try desk.folder.outbox.setBase(of: id, to: "v1")
      desk.live[id] = try desk.lies(id, "last", in: ".Trash")
    }
    desk.distant = ["f1"]
    desk.space.change("d", ["state": "trashed"])
    try await desk.hear()
    _ = try shown(try await desk.remove(["d"])[0])
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
    try same(try await desk.folder.face(of: "f1", words)?.hold, .asFolder)
    // The person deletes one of them from the trash, and then the other gets a content of its own.
    try same(try await desk.remove(["f0"], .erase), [.removed])
    desk.distant = []
    try await desk.folder.keepLastCopies()
    try same(try await desk.folder.list(.workingSet, after: "", words).faces.map(\.item.id), ["f1"])
  }
  test("a file whose content is not here is looked at again when it gets one in the trash") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    desk.distant = ["f0"]
    try await desk.throwAway("d")
    try same(try await desk.folder.face(of: "f0", words)?.hold, .asFolder)
    desk.distant = []
    _ = try shown(try await desk.edit("f0", file: desk.file("anew"), base: "v1"))
    try await desk.folder.keepLastCopies()
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
  }
  test("what nobody can find is looked for again, and only what was asked about is kept meanwhile") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(3, in: "d") + files(2, prefix: "g"))
    let words = Phrases(.en)
    for id in ids(0..<3) + ["g0"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    func hold(_ id: String) async throws -> Face.Hold? { try await desk.folder.face(of: id, words)?.hold }
    try await desk.throwAway("d")
    let looked = desk.clock.now
    try same(try await hold("f0"), .stays, "with the answer that takes the folder")
    try same(try await hold("f1"), .asFolder, "the system would load it")
    try await desk.throwAway("g0")
    try same(try await hold("g0"), .stays, "nobody knows whether its content is here")
    // Once more, and later each time.
    let asked = desk.sought.filter { $0 == "f1" }.count
    try await desk.folder.keepLastCopies()
    try same(desk.sought.filter { $0 == "f1" }.count, asked)
    try same(try await desk.folder.settle().again, looked.addingTimeInterval(SpaceFolder.absent))
    desk.clock.now = looked.addingTimeInterval(60)
    desk.live["f1"] = try desk.lies("f1", "last", in: ".Trash")
    desk.live["g0"] = try desk.lies("g0", "", in: ".Trash")
    desk.distant.insert("g0")
    let settled = try await desk.folder.settle()
    try check(settled.isNews, "the system is to hear it")
    try same(settled.again, looked.addingTimeInterval(60 + 2 * SpaceFolder.absent), "f2 is not found yet")
    try same(try await hold("f1"), .stays)
    try same(try await hold("g0"), .asFolder, "there is nothing to keep")
    desk.live["f2"] = try desk.lies("f2", "last", in: ".Trash")
    desk.clock.now = settled.again!
    try same(try await desk.folder.settle().again, nil)
    try same(try await hold("f2"), .stays)
  }
  test("while the disk is asked, a file may come back or its content may come") { place in
    let version = try place.content("whole").id
    let desk = try await Desk(place, [row("d", "folder")] + (0..<2).map { row("f\($0)", in: "d", contentV: version) })
    let words = Phrases(.en)
    for id in ids(0..<2) {
      try desk.folder.outbox.setBase(of: id, to: version)
      desk.live[id] = try desk.lies(id, "", in: ".Trash")
    }
    desk.distant = ["f0"]
    let temporary = place.file("temporary")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    let folder = desk.folder!
    try await desk.remove(["d"])
    desk.seeks = { id in
      if id == "f0" {
        let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
        _ = try? await folder.content(of: "f0", into: temporary, loader: storage, site: nil)
      }
    }
    try await desk.settle()
    try same(try await folder.face(of: "f0", words)?.hold, .stays, "its content came during the look")
    desk.seeks = { _ in }
    try folder.outbox.database.run("delete from stays")
    desk.seeks = { id in
      if id == "f1" {
        desk.space.change("d", ["state": "active"])
        _ = try? await folder.refresh()
      }
    }
    try await folder.keepLastCopies()
    try same(try await folder.face(of: "f1", words)?.hold, .asFolder, "the space has it again")
  }
  test("of a file that is on its way back the system does not hear that it is in the trash") { place in
    let desk = try await Desk(place, files(2))
    let words = Phrases(.en)
    for id in ids(0..<2) {
      try desk.folder.outbox.setBase(of: id, to: "v1")
      desk.live[id] = try desk.lies(id, "last", in: ".Trash")
      try await desk.throwAway(id)
    }
    // An older Soty wrote none of this down.
    try desk.folder.outbox.database.run("delete from stays")
    desk.space.erase("f0")
    try await desk.hear()
    let since = try desk.folder.anchor()!.text
    desk.space.lose = cut
    for id in ids(0..<2) {
      desk.live[id] = try desk.lies(id, "last")
      try same(try await desk.edit(id, parent: "root", isFromTrash: true), .trouble(.unreachable))
    }
    try same(try await desk.folder.changes(since: since, words)?.changed.map(\.item.id), [])
    // Neither does it when that was written down before.
    try await desk.folder.keepLastCopies(of: "f0")
    try same(try await desk.folder.changes(since: since, words)?.changed.map(\.item.id), [])
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    let back = try shown(try await desk.edit("f1", parent: "root", isFromTrash: true))
    try same(back.id, "f1")
    try same(try await desk.folder.changes(since: since, words)?.changed.first { $0.item.id == "f1" }?.hold, .asFolder)
  }
  test("a file that is kept and chosen for this computer is told of once, also when Soty has erased it") { place in
    let desk = try await Desk(place, files(1))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    let before = try desk.folder.anchor()!.text
    try await desk.remove(["f0"])
    try await desk.settle()
    try desk.folder.keep(["f0"], true)
    try await desk.remove(["f0"])
    desk.space.erase("f0")
    try await desk.hear()
    let since = Anchor(epoch: epoch, seq: try desk.folder.anchor()!.seq, pins: Anchor(before)!.pins).text
    try same(try await desk.folder.changes(since: since, words)?.changed.map(\.item.id), ["f0"])
  }
  test("what has come for the trash is not looked for any more, and calls nobody") { place in
    let version = try place.content("whole").id
    let desk = try await Desk(place, [row("d", "folder"), row("f0", in: "d", contentV: version)])
    try desk.folder.outbox.setBase(of: "f0", to: version)
    try await desk.throwAway("d")
    try check(try await desk.folder.settle().again != nil, "nobody has found it yet")
    let temporary = place.file("temporary")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    let storage = Storage([{ _, file in try Storage.add("whole", to: file) }])
    _ = try await desk.folder.content(of: "f0", into: temporary, loader: storage, site: nil)
    try same(desk.folder.nextLook, nil)
    desk.clock.now.addTimeInterval(SpaceFolder.absent + 1)
    try same(try await desk.folder.settle().again, nil)
    try same(try desk.folder.board.state().wake, nil)
    // Kept in any other way it has no time either.
    try desk.folder.outbox.database.run("delete from stays")
    try await desk.folder.keepLastCopies()
    try check(desk.folder.nextLook != nil)
    try desk.folder.outbox.database.run("insert into stays(item, state, at) values('f0', 1, 1)")
    try await desk.folder.keepLastCopies()
    try same(desk.folder.nextLook, nil)
  }
  test("a file that is nowhere wakes nobody") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(3, in: "d"))
    let words = Phrases(.en)
    for id in ids(0..<3) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    // Somebody else erases one and throws another away, and the system takes both off this disk.
    let since = try desk.folder.anchor()!.text
    desk.space.erase("f0")
    desk.space.change("f2", ["state": "trashed"])
    let news = try await desk.folder.changes(since: since, words)
    try same(news?.gone.sorted(), ["f0", "f2"])
    _ = try await desk.folder.changes(since: news!.next.text, words)
    for id in ["f0", "f2"] { try same(try desk.folder.outbox.base(of: id), nil, id) }
    try await desk.throwAway("d")
    try same(desk.sought.filter { $0 == "f0" || $0 == "f2" }, [])
    // The other is looked for by this process alone: a new one looks by itself.
    try check(try await desk.folder.settle().again != nil)
    try same(try desk.folder.board.state().wake, nil)
    try await desk.open()
    try check(try await desk.folder.settle().again != nil)
    try same(try desk.folder.board.state().wake, nil)
  }
  test("what the system has not taken off this disk yet is kept when its folder goes to the trash") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    let since = try desk.folder.anchor()!.text
    desk.space.erase("f0")
    // The answer does not arrive, and the system asks from the same place.
    for _ in 0..<2 { try same(try await desk.folder.changes(since: since, words)?.gone, ["f0"]) }
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
  }
  test("erased in Soty a moment before, a file stays in the trash of this Mac") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d") + files(1, prefix: "g"))
    let words = Phrases(.en)
    for id in ["f0", "g0"] {
      try desk.folder.outbox.setBase(of: id, to: "v1")
      desk.live[id] = try desk.lies(id, "last", in: ".Trash")
    }
    desk.space.erase("g0")
    try await desk.hear()
    try same(try shown(try await desk.remove(["g0"])[0]).state, .trashed)
    try same(try await desk.folder.face(of: "g0", words)?.hold, .stays)
    // The space has not heard of the folder yet, and erases what is in it.
    try await desk.remove(["d"])
    try check(try desk.folder.mirror.isLive("d"))
    let since = try desk.folder.anchor()!.text
    desk.space.erase("f0")
    let news = try await desk.folder.changes(since: since, words)
    try same(news?.gone, [])
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
    // A catalogue has its ending once.
    let catalog = try shown(
      try await desk.folder.bin(
        .init(id: "c", base: "catalog", savedAt: start, home: (parent: "", name: "c" + CatalogFile.ending))))
    try same(try desk.folder.face(catalog, words).filename, "c" + CatalogFile.ending)
  }
  test("erased in a folder that went with the one above it, a file stays in the trash of this Mac") { place in
    let rows = [row("p", "folder"), row("d", in: "p", "folder")] + files(1, in: "d")
    let desk = try await Desk(place, rows)
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    // Somebody else throws away the one above, and the person the one in it.
    desk.space.change("p", ["state": "trashed"])
    try await desk.hear()
    try await desk.remove(["d"])
    let since = try desk.folder.anchor()!.text
    desk.space.erase("f0")
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
  }
  test("erased while its folder was away, a file goes to the space again when the folder is back") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "g"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    desk.space.erase("f0")
    let since = try desk.folder.anchor()!.text
    let away = try await desk.folder.changes(since: since, words)
    try same(away?.gone, [])
    try same(try desk.folder.owed(), [], "it lies in the trash still")
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.change("d", ["state": "active"])
    let back = try await desk.folder.changes(since: away!.next.text, words)
    try same(back?.gone, [])
    let face = try await desk.folder.face(of: "f0", words)
    try same([face?.item.parentId, face?.nameInBin], ["d", nil], "the system would take it away")
    try same(face?.hold, .stays)
    try same(try desk.folder.owed(), ["f0"])
    let new = try shown(try await desk.edit("f0", file: desk.file("last"), base: "v1", home: "d"))
    try same(new.contentV, try place.content("last").id)
    try same(new.parentId, "d")
    try same(try desk.folder.owed(), [])
  }
  test("what was left behind goes to the space under another name and in another folder too") { _ in
    for (name, parent) in [("x", nil), (nil, "g"), (nil, nil)] as [(String?, String?)] {
      let (desk, _) = try await leftDesk()
      let new = try shown(try await desk.edit("f0", name: name, parent: parent, home: "d"))
      try same([new.name, new.parentId], [name ?? "f0", parent ?? "d"])
      try same(new.contentV, try desk.place.content("last").id)
      try same(try desk.folder.owed(), [])
    }
  }
  test("the news end before what a call has made, until the system has its answer or two seconds are over") { _ in
    let words = Phrases(.en)
    // What comes back with its content, what comes back without it, a new folder, what is written into a file that is
    // gone from the space, what is written into one that is not, what is written into one that somebody else has thrown
    // away, and what nobody has asked for.
    for way in 0..<8 {
      let desk: Desk
      switch way {
      case 1:
        let (erased, mine) = try await erasedDesk()
        erased.space.erased = [mine: 4]
        desk = erased
      case 3, 4, 5, 7:
        desk = try await Desk(try Place(), files(9) + files(9, prefix: "h"))
        try desk.folder.outbox.setBase(of: "f0", to: "v1")
      default: desk = try await leftDesk(in: "e").0
      }
      // The system has all that came before.
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
      let since = try desk.folder.anchor()!.text
      let other = way == 1 ? "f5" : "h5"
      var looks = 0
      desk.meanwhile = { looks += 1 }
      var made: String?
      var told: [(ids: [String], gone: [String], looks: Int, isMore: Bool)] = []
      await desk.folder.answering {
        do {
          desk.space.change(other, ["name": "before"])
          switch way {
          case 0: made = try shown(try await desk.edit("f0", home: "e")).id
          case 1: made = try shown(try await desk.edit("f0", name: "b.mp4", parent: "root")).id
          case 2: made = try shown(try await desk.add("New", nil, .folder)).id
          case 3:
            desk.space.erase("f0")
            made = try shown(try await desk.edit("f0", file: desk.file("new"), base: "v1")).id
          case 4: made = try shown(try await desk.edit("f0", file: desk.file("new"), base: "v1")).id
          case 5:
            desk.space.change("f0", ["state": "trashed"])
            made = try shown(try await desk.edit("f0", file: desk.file("new"), base: "v1")).id
          case 7:
            // Another call has heard of it, and the system has not.
            desk.space.erase("f0")
            try await desk.hear()
            made = try shown(try await desk.edit("f0", file: desk.file("new"), base: "v1")).id
          default:
            made = "h0"
            desk.space.change("h0", ["name": "h 0"])
          }
          looks = 0
          var last = since
          for _ in 0..<2 {
            guard let news = try await desk.folder.changes(since: last, words) else { return }
            told.append((news.changed.map(\.item.id), news.gone, looks, news.isMore))
            last = news.next.text
          }
        } catch { print("\(way): \(error)") }
      }
      guard told.count == 2, let made else { throw Broken(description: "\(way): \(told)") }
      try check((way == 4) == (made == "f0"), "\(way): a new number, or the one it had")
      try check(told[0].ids.contains(other), "\(way): what comes before it is told at once")
      try same(told[0].looks, 0, "\(way)")
      let isNew = ![4, 6].contains(way)
      try same(told[0].gone, [], "\(way): nor is the one it was written into taken away before")
      try same(told[0].ids.contains(made), !isNew, "\(way): not before its answer")
      try same(told[0].isMore, isNew, "\(way): the system asks on")
      try same(told[1].ids.contains(made), isNew, "\(way): a long call holds nothing back for ever")
      try same(told[1].looks, isNew ? 8 : 0, "\(way): a quarter of a second each")
      looks = 0
      let after = try await desk.folder.changes(since: since, words)
      try same(after?.changed.filter { [made, other].contains($0.item.id) }.count, 2, "\(way)")
      try same([looks, after?.isMore == false ? 0 : 1], [0, 0], "\(way): the system has the answer")
      try same(after?.gone.contains("f0"), [3, 5, 7].contains(way), "\(way)")
    }
  }
  test("a look on this disk that takes long does not use up the time that the news wait") { _ in
    let (desk, _) = try await leftDesk(in: "e")
    let clock = desk.clock
    // Nobody could find this one when it was thrown away, and it is looked for once more.
    try desk.folder.outbox.setBase(of: "h0", to: "v1")
    try await desk.throwAway("h0")
    let since = try desk.folder.anchor()!.text
    var looks = 0
    var sought = 0
    await desk.folder.answering {
      _ = try? await desk.edit("f0", home: "e")
      clock.now = desk.folder.nextLook ?? clock.now
      sought = desk.sought.count
      desk.seeks = { _ in clock.now.addTimeInterval(3) }
      desk.meanwhile = { looks += 1 }
      _ = try? await desk.folder.changes(since: since, Phrases(.en))
      desk.meanwhile = {}
    }
    try same(desk.sought.dropFirst(sought).filter { $0 == "h0" }.count, 1, "it was looked for")
    try same(looks, 8, "two seconds after a look that has taken three")
  }
  test("news that wait for an answer go as soon as it is there") { _ in
    let (desk, before) = try await leftDesk(in: "e")
    let folder = desk.folder!
    let isAnswered = OSAllocatedUnfairLock(initialState: false)
    let looks = OSAllocatedUnfairLock(initialState: 0)
    let call = Task {
      await folder.answering {
        _ = try? await desk.edit("f0", home: "e")
        while !isAnswered.withLock({ $0 }) { try? await Task.sleep(nanoseconds: 1_000_000) }
      }
    }
    for _ in 0..<5000 where try desk.space.count("/uploads") == 0 || desk.folder.owed() != [] {
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    desk.meanwhile = {
      if looks.withLock({ $0 += 1; return $0 }) != 1 { return }
      isAnswered.withLock { $0 = true }
      for _ in 0..<2000 where !folder.births.withLock({ $0.isEmpty }) { try await Task.sleep(nanoseconds: 1_000_000) }
    }
    let news = try await folder.changes(since: before.next.text, Phrases(.en))
    isAnswered.withLock { $0 = true }
    await call.value
    try same(news?.changed.filter { $0.item.contentV != nil && $0.item.name == "f0" }.count, 1)
    try same(looks.withLock { $0 }, 2, "one look for the news, and the time that the answer has for its way")
  }
  test("a folder that Soty has erased comes back with all that lay in it, whoever is first") { _ in
    try await comesBackInAnyOrder(isHeard: true)
  }
  test("a folder comes back whole, whoever is first, also when this Mac hears only then that Soty has erased it") { _ in
    try await comesBackInAnyOrder(isHeard: false)
  }
  test("an empty folder in one that comes back comes back too") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    try same(try await desk.edit("v", home: "e", isFolder: true), .trouble(.waits), "it lies in the trash still")
    let known = ["d": try await desk.comesBack("d").id]
    let folder = try await desk.comesBack("v", known)
    try same([folder.name, folder.kind.rawValue], ["v", "folder"])
    try check(desk.tree().contains("/d/e/v"))
    try same(try await desk.edit("e", home: "d", isFolder: true), .item(try await desk.comesBack("e"), fetch: false))
  }
  test("all files of a folder that comes back find the same one when they come at once") { _ in
    for isFolderToo in [false, true] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      try await withThrowingTaskGroup(of: Void.self) { group in
        for id in (isFolderToo ? ["d", "e"] : []) + ids(0..<3) { group.addTask { _ = try await desk.comesBack(id) } }
        try await group.waitForAll()
      }
      try same(desk.tree(), ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"], "\(isFolderToo)")
    }
  }
  test("a folder that comes back is made once, also when it gets another name just then") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    var other: Task<SpaceFolder.Reply, Error>?
    desk.space.meanwhile = { asked in
      guard other == nil, asked.path == "/folders" else { return }
      other = Task {
        try await desk.edit("d", name: "z", parent: "root", home: "root", isFromTrash: true, isFolder: true)
      }
      // It is as far as it can get meanwhile.
      try? await Task.sleep(nanoseconds: 50_000_000)
    }
    _ = try await desk.comesBack("f0")
    guard let other else { throw Broken(description: "no folder was made") }
    try same(try shown(try await other.value).name, "z")
    try same(desk.tree(), ["/g", "/z", "/z/f0"])
  }
  test("a folder that comes back is made once, though its answer was lost") { _ in
    for first in ["d", "f0"] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
      for _ in 0..<2 {
        desk.clock.sleep(60)
        let reply = try await desk.edit(
          first, parent: homes[first], home: homes[first]!, isFromTrash: first == "d", isFolder: first == "d")
        try same(reply, .trouble(.unreachable))
        try same(try desk.folder.owed(), first == "d" ? Set(ids(0..<3)) : [], first)
      }
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      try await desk.open()
      for id in ["d", "f0", "f1", "e", "f2"] { _ = try await desk.comesBack(id) }
      try same(desk.tree(), ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"], first)
    }
  }
  test("a folder that somebody has brought back in Soty meanwhile is not made once more") { _ in
    // The folder itself is there again, or another one with its name, and that one has one of the files too.
    for isSame in [true, false] {
      for order in [["d", "f0", "f1"], ["f0", "f1", "d"]] {
        let what = "\(isSame) \(order)"
        let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
        for id in ids(0..<2) {
          try desk.folder.outbox.setBase(of: id, to: "v1")
          desk.live[id] = try desk.lies(id, id, in: ".Trash")
        }
        try await desk.throwAway("d")
        for id in ids(0..<2) + (isSame ? [] : ["d"]) { desk.space.erase(id) }
        try await desk.hear()
        if isSame {
          desk.space.change("d", ["state": "active"])
        } else {
          let file = row("m", in: "n", name: "f0", contentV: try desk.place.content("f0").id)
          desk.space.make([row("n", "folder", name: "D"), file])
        }
        try desk.putBack(["d": "d"], ["f0": "d", "f1": "d"])
        for id in order { _ = try await desk.comesBack(id) }
        try check(!desk.space.asked.contains { $0.path == "/folders" }, "\(what): it is known that there is one")
        try same(desk.tree(), isSame ? ["/d", "/d/f0", "/d/f1"] : ["/D", "/D/f0", "/D/f1"], what)
        try same(try desk.folder.owed(), [], what)
        try same(try desk.folder.outbox.binned(), [], what)
        try same(try await desk.comesBack("d").id, isSame ? "d" : "n", what)
      }
    }
  }
  test("a folder of that name that is on its way to the trash is not taken for the one that comes back") { _ in
    let desk = try await awayDesk()
    desk.space.make([row("n", "folder", name: "d")])
    try await desk.hear()
    try desk.putBackAll()
    try await desk.remove(["n"])
    // The space would give this very one, and it is about to go.
    let early = try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true)
    try same(early, .trouble(.waits))
    try await desk.settle()
    let new = try await desk.comesBack("d")
    try check(new.id != "n")
    try await desk.settle()
    try same(try desk.folder.mirror.isLive(new.id), true)
  }
  test("a new folder is not laid into one of its name that is about to go") { _ in
    let desk = try await Desk(try Place(), [row("n", "folder", name: "New")] + files(9, prefix: "h"))
    try await desk.remove(["n"])
    try same(try await desk.add("New", nil, .folder), .trouble(.waits))
    try await desk.settle()
    try check(try shown(try await desk.add("New", nil, .folder)).id != "n")
    try same(desk.tree(), ["/New"])
  }
  test("what is put into a folder that comes back lies in it, whatever came first") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let new = try shown(try await desk.add("x", desk.file("x"), in: "d"))
    let old = try shown(try await desk.edit("h0", parent: "e"))
    try same(desk.tree(), ["/d", "/d/e", "/d/e/h0", "/d/x", "/g"])
    try same(try await desk.comesBack("d").id, new.parentId)
    try same(try await desk.comesBack("e", ["d": new.parentId!]).id, old.parentId)
  }
  test("a folder that comes back is waited for while the system is busy, and not for ever") { _ in
    for isBusy in [false, true] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      let place = desk.live["d"]
      desk.live["d"] = nil
      var looks = 0
      desk.meanwhile = {
        looks += 1
        if looks == 2, !isBusy { desk.live["d"] = place }
      }
      _ = try await desk.comesBack("f0")
      try same(desk.tree(), isBusy ? ["/f0", "/g"] : ["/d", "/d/f0", "/g"], "\(isBusy)")
      // Whether it is out of there, and then where the folder is.
      try same(looks, isBusy ? 8 : 2)
    }
  }
  test("what went elsewhere before its folder was back is not sent twice when that answer was lost") { _ in
    for isNew in [true, false] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      let (place, x) = (desk.live["d"], try desk.file("x"))
      func comes(_ home: String) async throws -> SpaceFolder.Reply {
        isNew ? try await desk.add("x", x, in: home) : try await desk.edit("f0", parent: home, home: home)
      }
      desk.live["d"] = nil
      desk.space.lose = cutAtTheEnd()
      try same(try await comes("d"), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.live["d"] = place
      desk.clock.sleep(60)
      try await desk.open()
      let new = try await desk.comesBack("d").id
      // By the old number of the folder, or by the new one.
      for home in ["d", new] { _ = try shown(try await comes(home)) }
      try same(desk.tree(), isNew ? ["/d", "/g", "/x"] : ["/d", "/f0", "/g"])
    }
  }
  test("a folder that comes back under another name after a lost answer is made once") { _ in
    for (name, parent) in [("z", "root"), ("d", "g"), ("z", "g")] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
      try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      let path = (parent == "g" ? "/g/" : "/") + name
      let back = try shown(
        try await desk.edit("d", name: name, parent: parent, home: parent, isFromTrash: true, isFolder: true))
      try same([back.name, back.parentId], [name, parent])
      _ = try await desk.comesBack("f0")
      try same(desk.tree(), ["/g", path, "\(path)/f0"].sorted())
    }
  }
  test("a folder that is thrown away again before it has its number goes to the trash of the space") { _ in
    enum Way: CaseIterable { case made, unheard, unasked, refused, atOnce }
    for way in Way.allCases {
      for how in [Removal.trash, .erase] {
        let what = "\(way) \(how)"
        let desk = try await awayDesk()
        try await desk.hear()
        try desk.putBackAll()
        func throwAgain() async throws -> SpaceFolder.Reply {
          try desk.putBack([:], [:])
          desk.live["d"] = try desk.lies("d", "", in: ".Trash")
          for id in ids(0..<3) { desk.live[id] = try desk.lies(id, id, in: ".Trash") }
          // What the system knows of it is still from the trash.
          return try await desk.folder.remove("d", named: "d", how, base: "folder", fromTrash: how == .erase)
        }
        var early: Task<SpaceFolder.Reply, Error>?
        switch way {
        case .made: break
        case .unheard: desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
        case .unasked: desk.space.lose = cut
        case .refused: desk.space.instead = ["/folders": [.refused(409, "TOO_DEEP")]]
        case .atOnce:
          desk.space.meanwhile = { asked in
            guard early == nil, asked.path == "/folders" else { return }
            early = Task { try await throwAgain() }
            // It is as far as it can get meanwhile.
            try? await Task.sleep(nanoseconds: 50_000_000)
          }
        }
        _ = try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true)
        desk.space.lose = { _, _ in nil }
        desk.clock.sleep(60)
        var thrown: SpaceFolder.Reply
        if let early { thrown = try await early.value } else { thrown = try await throwAgain() }
        for _ in 0..<4 {
          try await desk.hear()
          try await desk.settle()
          if case .trouble = thrown { thrown = try await throwAgain() }
        }
        if how == .trash { try same(try shown(thrown).state, .trashed, what) } else { try same(thrown, .removed, what) }
        try same(desk.tree(), ["/g"], what)
        if how == .trash {
          try same(try desk.folder.owed(), [], what)
          for id in ids(0..<3) {
            try same(try desk.folder.outbox.stay(of: id)?.stay.isKept, true, "\(what): \(id) is the last copy")
          }
        }
      }
    }
  }
  test("a folder that comes back lies where the person has put it, whoever is first") { _ in
    for order in [["d", "f0"], ["f0", "d"]] {
      let desk = try await awayDesk()
      try desk.putBackAll(as: "g/new")
      desk.holders["g"] = "g"
      for id in order {
        if id == "d" {
          _ = try shown(try await desk.edit("d", name: "new", parent: "g", home: "g", isFromTrash: true, isFolder: true))
        } else {
          _ = try await desk.comesBack(id)
          try same(desk.tree(), ["/g", "/g/new", "/g/new/f0"], "\(order)")
        }
      }
      try same(desk.tree(), ["/g", "/g/new", "/g/new/f0"], "\(order)")
      // Moved and renamed before the system has heard its new number.
      let moved = try shown(
        try await desk.edit("d", name: "last", parent: "root", home: "root", isFromTrash: true, isFolder: true))
      try same([moved.name, moved.parentId], ["last", "root"])
      try same(desk.tree(), ["/g", "/last", "/last/f0"], "\(order)")
      // Nothing has changed that the space has to know.
      try same(try await desk.edit("d", home: "root", isFolder: true), .item(moved, fetch: false))
    }
  }
  test("a file in a folder that lies in the trash still does not bring that back") { _ in
    let desk = try await awayDesk()
    desk.live["d"] = try desk.lies("d", "", in: ".Trash")
    let new = try shown(try await desk.edit("f0", file: desk.file("new"), base: "v1", home: "d"))
    try same(new.parentId, "root")
    try same(desk.tree(), ["/f0", "/g"])
    try same(try desk.folder.outbox.nameInBin("d") != nil, true)
  }
  test("what has not gone yet when its folder is thrown away again stays with it in the trash") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let new = try await desk.comesBack("d").id
    try same(try desk.folder.owed(), Set(ids(0..<3)))
    try await desk.hear()
    for id in ids(0..<3) { desk.live[id] = try desk.lies(id, id, in: ".Trash") }
    try await desk.throwAway(new)
    let since = try desk.folder.anchor()!.text
    try same(try await desk.folder.changes(since: since, Phrases(.en))?.gone, [])
    try same(try desk.folder.owed(), [], "nobody has taken them out")
    try same(try desk.folder.outbox.kept(in: new), ids(0..<3))
    // And it comes back once more.
    desk.space.change(new, ["state": "active"])
    try desk.putBackAll()
    _ = try shown(try await desk.edit(new, name: "d", parent: "root", isFromTrash: true, isFolder: true))
    try same(try desk.folder.owed(), Set(ids(0..<3)))
    for id in ids(0..<3) { _ = try await desk.comesBack(id) }
    try same(desk.tree(), ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"])
  }
  test("the files of a folder that comes back are kept, also when nobody could find them in the trash") { _ in
    let desk = try await awayDesk(isLost: true)
    try desk.putBackAll()
    let since = try desk.folder.anchor()!.text
    let new = try await desk.comesBack("d").id
    try same(try desk.folder.owed(), Set(ids(0..<3)), "before anybody asks for news")
    let news = try await desk.folder.changes(since: since, Phrases(.en))!
    try same(news.gone, [])
    try same(try desk.folder.owed(), Set(ids(0..<3)))
    try same(news.changed.map(\.item.id).filter(ids(0..<3).contains), [], "it would lay them where they were")
    // They lie in the new one now. `e` has no number of its own yet.
    for (id, parent) in zip(ids(0..<3), [new, new, "e"]) {
      try same(try await desk.folder.face(of: id, Phrases(.en))?.item.parentId, parent, id)
    }
  }
  test("what the system makes anew under an old number is what has come back already") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let file = try await desk.comesBack("f0")
    let words = Phrases(.en)
    // All have gone up before the folder itself, and the system has heard that this number is past.
    for id in ["f1", "f2"] { _ = try await desk.comesBack(id) }
    let before = desk.tree()
    let folder = try shown(try await desk.add("d", nil, as: "d", .folder))
    try same(folder.id, file.parentId)
    try same(try shown(try await desk.add("f0", desk.file("f0"), as: "f0", in: "d")), file)
    try same(desk.tree(), before)
    try same(try await desk.folder.face(of: folder.id, words)?.item.name, "d")
  }
  test("a folder that has a new number is out of the trash also when the process ended before") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    desk.space.make([row("n", "folder", name: "d")])
    try await desk.hear()
    try desk.folder.outbox.done(Outbox.creation("lost:d"), item: "n", now: desk.clock.now)
    try await desk.open()
    try same(try await desk.comesBack("d").id, "n")
    try same(try desk.folder.outbox.binned(), [])
    try same(try desk.folder.owed(), Set(ids(0..<3)))
  }
  test("a new file laid into a folder under its old number goes into the one that has come back") { _ in
    for isMeanwhile in [false, true] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      if isMeanwhile {
        // The folder has its number only while the file is on its way.
        var isDone = false
        desk.space.meanwhile = { asked in
          guard asked.path == "/uploads", !isDone else { return }
          isDone = true
          _ = try? await desk.comesBack("d")
        }
      } else {
        let new = try await desk.comesBack("d").id
        // Under the old number the system has nothing any more.
        desk.live["d"] = nil
        _ = try shown(try await desk.add("y", desk.file("y"), as: "t2", in: "d"))
        let parents = desk.space.asked.filter { $0.path == "/uploads" }.map { $0.body["parent"] as? String }
        try same(parents, [new], "the space would refuse the other")
      }
      _ = try shown(try await desk.add("x", desk.file("x"), in: "d"))
      _ = try shown(try await desk.edit("h0", name: "x 2", parent: "d", home: "d"))
      try same(desk.tree(), ["/d", "/d/x", "/d/x 2"] + (isMeanwhile ? [] : ["/d/y"]) + ["/g"], "\(isMeanwhile)")
    }
  }
  test("a folder that has come back and is erased once more comes back again") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let first = try await desk.comesBack("d").id
    _ = try await desk.comesBack("f0")
    try await desk.throwAway(first)
    for row in desk.space.rows.values where row["parentId"] as? String == first { desk.space.erase(row["id"] as! String) }
    desk.space.erase(first)
    try await desk.hear()
    let second = try shown(try await desk.edit(first, name: "d", parent: "root", isFromTrash: true, isFolder: true)).id
    try check(second != first)
    // Whoever knows only the first number finds it too, and at once.
    (desk.live["d"], desk.live[first]) = (nil, nil)
    try same(try await desk.comesBack("f1").parentId, second)
    try same(desk.space.asked.last { $0.path == "/uploads" }?.body["parent"] as? String, second)
    try same(try await desk.comesBack("d").id, second)
    try same(desk.tree(), ["/d", "/d/f1", "/g"])
  }
  test("a file of a folder that comes back is kept, also when nobody can find it even then") { _ in
    let words = Phrases(.en)
    for isFound in [true, false] {
      let desk = try await awayDesk(isLost: true)
      try desk.putBackAll()
      let places = desk.live
      for id in ids(0..<3) { desk.live[id] = nil }
      let since = try desk.folder.anchor()!.text
      let new = try await desk.comesBack("d").id
      try same(try await desk.folder.changes(since: since, words)?.gone, [])
      try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), "the system would take it away")
      if isFound {
        desk.clock.sleep(11)
        desk.live = places
        try same(try await desk.folder.changes(since: since, words)?.gone, [])
        try same(try desk.folder.owed(), Set(ids(0..<3)))
        for id in ids(0..<3) { _ = try await desk.comesBack(id, ["d": new]) }
        try same(desk.tree(), ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"])
        continue
      }
      for _ in 0..<26 {
        try check(!(try desk.folder.owed().contains("f0")))
        desk.clock.sleep(3601)
        _ = try await desk.folder.changes(since: since, words)
      }
      try same(try await desk.edit("f0", name: "z", home: "d"), .noSuchItem, "it is not looked for for ever")
      try same(desk.folder.nextLook, nil)
    }
  }
  test("a file that nobody could find in the trash for long is looked for anew when its folder comes back") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    // The pauses are as long as they get.
    for _ in 0..<12 {
      desk.clock.sleep(3601)
      _ = try await desk.folder.changes(since: since, words)
    }
    try desk.putBackAll()
    let places = desk.live
    for id in ids(0..<3) { desk.live[id] = nil }
    _ = try await desk.comesBack("d")
    try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), "the system would take it away")
    try same(try await desk.folder.changes(since: since, words)?.gone.filter(ids(0..<3).contains), [])
    desk.clock.sleep(11)
    desk.live = places
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), Set(ids(0..<3)))
  }
  test("what was written last stays held when the file is thrown away before its new number was heard") { _ in
    let desk = try await Desk(try Place(), files(1) + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.space.erase("f0")
    try await desk.hear()
    // The system does not hear this answer, and knows only the old number.
    let new = try shown(try await desk.edit("f0", file: desk.file("one"), base: "v1")).id
    func binned() async throws -> SpaceFolder.Reply {
      try await desk.folder.bin(
        .init(id: "f0", file: desk.file("two"), base: "v1", savedAt: start, home: ("root", "f0")))
    }
    for id in ["f0", new] { desk.live[id] = try desk.lies("f0", "two", in: ".Trash") }
    try same(try await binned(), .trouble(.waits))
    try await desk.settle()
    try same(try shown(try await binned()).id, new)
    try same(desk.space.state(new), "trashed")
    // It is taken out again, and the space has no room at first.
    desk.live[new] = try desk.lies("f0", "two")
    desk.space.instead["/uploads"] = [.refused(409, "QUOTA", ["need": 5, "free": 0])]
    _ = try await desk.edit(new, name: "f0", parent: "root", isFromTrash: true)
    try same(try desk.folder.mayLetGo(new), false, "the last content is here only")
    try same(try desk.folder.owed(), [new])
    try await desk.folder.tidy()
    _ = try shown(try await desk.edit(new, name: "f0", file: desk.live[new]))
    try same(desk.space.rows[new]?["contentV"] as? String, try desk.place.content("two").id)
    try same(try desk.folder.owed(), [])
    try same(desk.tree(), ["/f0"])
  }
  test("the folders above a file that is still looked for are not said to be gone until that ends") { _ in
    let words = Phrases(.en)
    // This Mac hears only now that they were erased, or one of the files was found and was here first.
    for isFirst in [false, true] {
      let desk = try await awayDesk(isHeard: isFirst, isLost: true)
      var since = try desk.folder.anchor()!.text
      try desk.putBackAll()
      for id in ids(isFirst ? 1..<3 : 0..<3) { desk.live[id] = nil }
      _ = try await desk.comesBack(isFirst ? "f0" : "d")
      let held = Set(["e", "f1", "f2"] + (isFirst ? ["d"] : ["f0"]))
      func news() async throws -> Set<String> {
        let news = try await desk.folder.changes(since: since, words)!
        since = news.next.text
        return held.intersection(news.gone)
      }
      for _ in 0..<2 { try same(try await news(), [], "\(isFirst)") }
      do {
        _ = try await desk.folder.list(.folder("e"), after: "", words)
        try check(false, "\(isFirst): the system would hear that there is no such folder")
      } catch SpaceFolder.Trouble.waits {}
      do {
        _ = try await desk.folder.face(of: "e", words)
        try check(false, "\(isFirst): the system would hear that there is no such folder")
      } catch SpaceFolder.Trouble.waits {}
      var gone: Set<String> = []
      for _ in 0..<26 {
        desk.clock.sleep(3601)
        gone.formUnion(try await news())
      }
      try same(try desk.folder.notGone(), [], "\(isFirst)")
      try check(gone.contains("e"), "\(isFirst): it would lie there empty")
      try same(try await desk.folder.face(of: "e", words)?.item.id, nil)
    }
  }
  test("a file that nobody could find for long is not given up while the answer about its folder comes") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    // The pauses are as long as they get, and the last one is over.
    for _ in 0..<12 {
      desk.clock.sleep(3601)
      _ = try await desk.folder.changes(since: since, words)
    }
    desk.clock.sleep(3601)
    try desk.putBackAll()
    let places = desk.live
    for id in ids(0..<3) { desk.live[id] = nil }
    var (isMade, looks) = (false, 0)
    desk.space.meanwhile = { asked in
      if asked.path == "/folders" {
        // The answer does not follow on what this Mac knows, and the space is asked for what is between.
        desk.space.change("h0", ["name": "h 0"])
        isMade = true
      } else if asked.path == "/changes", isMade {
        isMade = false
        looks += 1
        try? await desk.folder.keepLastCopies()
      }
    }
    _ = try await desk.comesBack("d")
    try same(looks, 1)
    desk.space.meanwhile = { _ in }
    try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), "the system would take it away")
    desk.clock.sleep(60)
    desk.live = places
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), Set(ids(0..<3)))
  }
  test("a folder that came back unheard and is deleted for good does not stay in the space") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
    try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    try same(desk.tree(), ["/d", "/g"])
    desk.clock.sleep(60)
    for id in ["d"] + ids(0..<3) { desk.live[id] = nil }
    // The space refuses to delete what this Mac has not heard of.
    try await desk.hear()
    // The system still knows the version it had in the trash.
    func deleted() async throws -> SpaceFolder.Reply {
      try await desk.folder.remove("d", named: "d", .erase, base: "folder", fromTrash: true)
    }
    try same(try await deleted(), .trouble(.waits))
    try await desk.settle()
    try same(try await deleted(), .removed)
    try same(desk.tree(), ["/g"])
  }
  test("a folder that is thrown away again before it goes to the space is not made there") { _ in
    for first in ["d", "f0"] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      let trash = try desk.lies("d", "", in: ".Trash")
      let back = desk.live["d"]
      var looks = 0
      desk.seeks = { id in
        guard id == "d" else { return }
        looks += 1
        // For the file its folder is looked for twice before, and lies in its place then.
        if looks == (first == "d" ? 1 : 3) { desk.live["d"] = trash }
      }
      let home = first == "d" ? "root" : "d"
      let reply = try await desk.edit(
        first, parent: home, home: home, isFromTrash: first == "d", isFolder: first == "d")
      try same(reply, .trouble(.waits), first)
      try same(desk.space.count("/folders"), 0, first)
      try check(try desk.folder.outbox.nameInBin("d") != nil, first)
      // And then it comes back after all.
      desk.seeks = { _ in }
      desk.live["d"] = back
      _ = try await desk.comesBack("d")
      _ = try await desk.comesBack("f0")
      try same(desk.tree(), ["/d", "/d/f0", "/g"], first)
    }
  }
  test("a file that goes to the space anew is not said to be gone while it is still read") { _ in
    let words = Phrases(.en)
    for isAsked in [false, true] {
      let desk = try await Desk(try Place(), files(1) + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      let since = try desk.folder.anchor()!.text
      desk.space.change("h5", ["name": "before"])
      desk.space.erase("f0")
      // Another call has heard of it, and the system has not.
      try await desk.hear()
      let file = try desk.file("new")
      let looks = OSAllocatedUnfairLock(initialState: 0)
      let other = OSAllocatedUnfairLock<Task<SpaceFolder.Reply?, Never>?>(initialState: nil)
      var told: News?
      let folder = desk.folder!
      desk.seeks = { id in
        guard id == "root" else { return }
        let look = looks.withLock { $0 += 1; return $0 }
        if look == 1, isAsked {
          // The system takes it for one that it does not know, and asks for it under the old number.
          let task = Task.detached { try? await desk.add("f0", file, as: "f0") }
          other.withLock { $0 = task }
          for _ in 0..<2000 where looks.withLock({ $0 }) < 2 { try? await Task.sleep(nanoseconds: 1_000_000) }
        } else if look == 1 {
          told = try? await folder.changes(since: since, words)
        } else {
          // That one is slower.
          for _ in 0..<2000 {
            if let made = try? folder.outbox.created("lost:f0"), !made.isEmpty { return }
            try? await Task.sleep(nanoseconds: 1_000_000)
          }
        }
      }
      var made: SpaceItem?
      await folder.answering { made = try? shown(try await desk.edit("f0", file: file, base: "v1")) }
      try check(made != nil)
      if isAsked {
        guard let reply = await other.withLock({ $0 })?.value else { throw Broken(description: "not asked") }
        try same(try shown(reply).id, made?.id)
        try same(desk.tree(), ["/before", "/f0"])
      } else {
        try same(told?.gone, [], "the system would take it away, and bring it as another one")
        try same(told?.isMore, true)
        try same(told?.changed.map(\.item.id), ["h5"])
      }
    }
  }
  test("a file nobody has found is not said to be gone before its folder has a new number") { _ in
    let words = Phrases(.en)
    let whole = ["/d", "/d/e", "/d/e/f2", "/d/f0", "/d/f1", "/g"]
    // In the trash the system could not say where these lie. Some were looked for there for long.
    for (lost, isAtOnce) in [(["f1", "f2"], false), (ids(0..<3), false), (["f1", "f2"], true)] {
      for isLong in [false, true] {
        let what = "\(lost) \(isAtOnce) \(isLong)"
        let desk = try await awayDesk(isHeard: false, lost: Set(lost))
        let since = try desk.folder.anchor()!.text
        for _ in 0..<(isLong ? 12 : 0) {
          desk.clock.sleep(3601)
          _ = try await desk.folder.changes(since: since, words)
        }
        desk.clock.sleep(3601)
        try desk.putBackAll()
        let places = desk.live
        for id in lost { desk.live[id] = nil }
        // The space says that it has none of these, and then the connection breaks. Or it does so at once, and the news
        // say it later.
        desk.space.lose = { _, asked in isAtOnce || asked.path == "/folders" ? .request : nil }
        let early = try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true)
        try same(early, .trouble(.unreachable), what)
        if isAtOnce { desk.space.lose = { _, _ in nil } }
        for _ in 0..<(isLong ? 30 : 3) {
          let gone = try await desk.folder.changes(since: since, words)!.gone
          try same(gone.filter((["d", "e"] + ids(0..<3)).contains), [], what)
          desk.clock.sleep(isLong ? 3601 : 41)
        }
        for id in lost {
          do {
            _ = try await desk.folder.face(of: id, words)
            try check(false, "\(what): the system would hear that there is no \(id)")
          } catch SpaceFolder.Trouble.waits {}
        }
        desk.space.lose = { _, _ in nil }
        desk.live = places
        let new = try await desk.comesBack("d").id
        _ = try await desk.folder.changes(since: since, words)
        for id in ids(0..<3) { _ = try await desk.comesBack(id, ["d": new]) }
        try same(desk.tree(), whole, what)
      }
    }
  }
  test("the search for a file ends also when no process lives until then") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    try desk.putBackAll()
    for id in ids(0..<3) { desk.live[id] = nil }
    _ = try await desk.comesBack("d")
    let held = Set(["e"] + ids(0..<3))
    /// The system starts the extension, asks twice, and ends it.
    func lives() async throws -> Set<String> {
      desk.clock.sleep(10_000)
      try await desk.open()
      var gone: Set<String> = []
      for _ in 0..<2 {
        gone.formUnion(try await desk.folder.changes(since: since, words)!.gone)
        desk.clock.sleep(11)
      }
      return gone.intersection(held)
    }
    for _ in 0..<7 { try same(try await lives(), [], "the day is not over") }
    var gone: Set<String> = []
    for _ in 0..<4 { gone.formUnion(try await lives()) }
    // The files lie nowhere, and only the folder is there to be taken away.
    try same(gone, ["e"], "the old folder would lie there empty")
    try same(try desk.folder.notGone(), [])
    try same(try await desk.edit("f0", name: "z", home: "d"), .noSuchItem)
  }
  test("a file is not given up by the first look after a long sleep, nor after few of them") { _ in
    let words = Phrases(.en)
    // The lid was closed for days, and the process may have slept along. Or for an hour, just before the day was over: it
    // begins when the folder goes to the space anew.
    for (looks, isKilled, sleep) in [(1, true, 200_000.0), (12, true, 200_000), (12, false, 200_000), (23, false, 6_900)] {
      let what = "\(looks) \(isKilled) \(sleep)"
      let desk = try await awayDesk(isLost: true)
      let since = try desk.folder.anchor()!.text
      try desk.putBackAll()
      let places = desk.live
      for id in ids(0..<3) { desk.live[id] = nil }
      _ = try await desk.comesBack("d")
      func look(after pause: TimeInterval, isNew: Bool = true) async throws {
        desk.clock.sleep(pause)
        if isNew { try await desk.open() }
        _ = try await desk.folder.changes(since: since, words)
      }
      for _ in 0..<looks { try await look(after: isKilled ? 60 : 3601, isNew: isKilled) }
      try await look(after: sleep, isNew: isKilled)
      if looks == 1 { try await look(after: 11, isNew: false) }
      try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), what)
      desk.live = places
      try await look(after: isKilled ? 60 : 3601, isNew: false)
      try same(try desk.folder.owed(), Set(ids(0..<3)), what)
    }
  }
  test("the files of a folder that comes back twice are looked for from the beginning each time") { _ in
    let words = Phrases(.en)
    // For long by one process, or often by many. Or until nobody looked for them any more.
    // Or for so long that the day would be over soon after it is back.
    for (times, isOften) in [(8, false), (12, true), (23, false), (26, false)] {
      let what = "\(times) \(isOften)"
      let desk = try await awayDesk(isLost: true)
      let since = try desk.folder.anchor()!.text
      try desk.putBackAll()
      let places = desk.live
      for id in ids(0..<3) { desk.live[id] = nil }
      let first = try await desk.comesBack("d").id
      for _ in 0..<times {
        desk.clock.sleep(isOften ? 60 : 3601)
        if isOften { try await desk.open() }
        _ = try await desk.folder.changes(since: since, words)
      }
      try await desk.throwAway(first)
      desk.space.erase(first)
      try await desk.hear()
      desk.clock.sleep(7200)
      let again = try await desk.edit(first, name: "d", parent: "root", isFromTrash: true, isFolder: true)
      try check(try shown(again).id != first)
      // As soon as each look is due, and then so late that the Mac may have slept.
      for pause in [11, 21, 41, isOften ? 90_000 : 3601] {
        desk.clock.sleep(TimeInterval(pause))
        _ = try await desk.folder.changes(since: since, words)
      }
      try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), what)
      desk.clock.sleep(3601)
      desk.live = places
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), Set(ids(0..<3)), what)
    }
  }
  test("a file nobody finds is not given up while its folder lies in the trash again") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    try desk.putBackAll()
    let places = desk.live
    for id in ids(0..<3) { desk.live[id] = nil }
    let first = try await desk.comesBack("d").id
    _ = try await desk.folder.changes(since: since, words)
    try await desk.throwAway(first)
    desk.space.erase(first)
    try await desk.hear()
    // For more than a day, and often. Said to be gone, they would go from the trash too.
    for _ in 0..<30 {
      desk.clock.sleep(3601)
      try same(try await desk.folder.changes(since: since, words)?.gone.filter(ids(0..<3).contains), [])
    }
    func comes() async throws -> SpaceFolder.Reply {
      try await desk.edit(first, name: "d", parent: "root", isFromTrash: true, isFolder: true)
    }
    // It comes out, and there is no connection.
    desk.space.lose = { _, _ in .request }
    try same(try await comes(), .trouble(.unreachable))
    try same(try await desk.folder.changes(since: since, words)?.gone.filter(ids(0..<3).contains), [])
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    desk.live = places
    _ = try shown(try await comes())
    try same(try desk.folder.owed(), Set(ids(0..<3)))

    // The same when Soty has erased only the files, and the space has their folder still.
    let other = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try other.folder.outbox.setBase(of: id, to: "v1") }
    try await other.throwAway("d")
    let start = try other.folder.anchor()!.text
    for id in ids(0..<2) { other.space.erase(id) }
    _ = try await other.folder.changes(since: start, words)
    try other.putBack(["d": "d"], ["f0": "d", "f1": "d"])
    let homes = other.live
    for id in ids(0..<2) { other.live[id] = nil }
    try same(try await other.comesBack("d").id, "d")
    _ = try await other.folder.changes(since: start, words)
    // It is not where it was, and the system knows of its return: otherwise the deletion would be taken back.
    other.live["d"] = nil
    try await other.hear()
    try await other.throwAway("d")
    try same(other.space.state("d"), "trashed")
    for _ in 0..<30 {
      other.clock.sleep(3601)
      try same(try await other.folder.changes(since: start, words)?.gone.filter(ids(0..<2).contains), [])
    }
    // Found there at last, it is kept.
    other.live["f0"] = try other.lies("f0", "f0", in: ".Trash")
    other.clock.sleep(3601)
    _ = try await other.folder.changes(since: start, words)
    try same(try other.folder.outbox.stay(of: "f0")?.stay, .kept)
    try same(try await other.comesBack("d").id, "d")
    other.live = homes
    _ = try await other.folder.changes(since: start, words)
    try same(try other.folder.owed(), Set(ids(0..<2)))
  }
  test("a file that Soty has erased before its folder is looked for when that comes back") { _ in
    let words = Phrases(.en)
    // Out of the trash of this Mac, or out of that of Soty.
    for (isHere, isHeard) in [(true, true), (true, false), (false, true), (false, false)] {
      for isFound in [true, false] {
        let what = "\(isHere) \(isHeard) \(isFound)"
        let desk = try await Desk(
          try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
        for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
        try await desk.throwAway("d")
        let since = try desk.folder.anchor()!.text
        // A file that a catalogue needs stays there, and its folder too.
        for id in ids(0..<2) { desk.space.erase(id) }
        if isHeard { _ = try await desk.folder.changes(since: since, words) }
        try desk.putBack(["d": "d"], ["f0": "d", "f1": "d"])
        let places = desk.live
        for id in ids(0..<2) { desk.live[id] = nil }
        if isHere {
          try same(try await desk.comesBack("d").id, "d", what)
        } else {
          desk.space.change("d", ["state": "active"])
        }
        for _ in 0..<2 {
          try same(try await desk.folder.changes(since: since, words)?.gone, [], what)
          desk.clock.sleep(41)
        }
        try same(try await desk.edit("f0", name: "z", home: "d"), .trouble(.waits), what)
        if isFound {
          desk.live = places
          _ = try await desk.folder.changes(since: since, words)
          try same(try desk.folder.owed(), Set(ids(0..<2)), what)
          for id in ids(0..<2) { _ = try await desk.comesBack(id) }
          try same(desk.tree(), ["/d", "/d/f0", "/d/f1"], what)
          continue
        }
        for _ in 0..<26 {
          desk.clock.sleep(3601)
          _ = try await desk.folder.changes(since: since, words)
        }
        try same(try await desk.edit("f0", name: "z", home: "d"), .noSuchItem, what)
        try same(desk.folder.nextLook, nil, what)
      }
    }
  }
  test("a file is not said to be gone while its folder is out of the trash and the space does not know it") { _ in
    let words = Phrases(.en)
    // The folder that was thrown away, or one that was taken out of that.
    for id in ["d", "e"] {
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      _ = try await desk.folder.changes(since: since, words)
      try desk.putBack(id == "d" ? ["d": "d", "e": "d/e"] : ["e": "g/e"], ["f0": id == "d" ? "d/e" : "g/e"])
      func comes() async throws -> SpaceFolder.Reply {
        try await desk.edit(id, name: id, parent: id == "d" ? "root" : "g", isFromTrash: true, isFolder: true)
      }
      // The space hears nothing of it, and somebody erases a file there meanwhile.
      desk.space.lose = { _, asked in asked.path == "/items/restore" ? .request : nil }
      try same(try await comes(), .trouble(.unreachable), id)
      desk.space.erase("f1")
      for _ in 0..<30 {
        let gone = try await desk.folder.changes(since: since, words)?.gone ?? []
        try check(!gone.contains("f1"), "\(id): the system would take it away")
        try same(try await desk.edit("f1", name: "z", home: "e"), .trouble(.waits), id)
        desk.clock.sleep(3601)
      }
      desk.space.lose = { _, _ in nil }
      try same(try shown(try await comes()).state, .active, id)
      desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/" + (id == "d" ? "d/e" : "g/e"))
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f1"], id)
    }
  }
  test("a folder that was brought back in Soty under its new number is looked through from the beginning") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    try desk.putBackAll()
    let places = desk.live
    for id in ids(0..<3) { desk.live[id] = nil }
    let first = try await desk.comesBack("d").id
    func look(_ times: Int) async throws {
      for _ in 0..<times {
        desk.clock.sleep(3601)
        _ = try await desk.folder.changes(since: since, words)
      }
    }
    // For half a day, and often. Then it lies in the trash for more than a day.
    try await look(12)
    try await desk.hear()
    try await desk.throwAway(first)
    try await look(30)
    desk.space.change(first, ["state": "active"])
    for _ in 0..<3 {
      desk.clock.sleep(3601)
      try same(try await desk.folder.changes(since: since, words)?.gone.filter(ids(0..<3).contains), [])
    }
    desk.live = places
    desk.clock.sleep(3601)
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), Set(ids(0..<3)))
  }
  test("what was erased in a folder that comes back into a list with a hole is looked for") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(3, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    let since = try desk.folder.anchor()!.text
    // This Mac has not heard of it when the answer about the folder comes, and then nothing more is heard.
    desk.space.erase("f1")
    try desk.putBack(["d": "d"], [:])
    desk.space.lose = { _, asked in asked.path == "/changes" ? .request : nil }
    try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
    try same(try desk.folder.mirror.isWhole, false)
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    desk.space.lose = { _, _ in nil }
    try same(try await desk.folder.changes(since: since, words)?.gone, [], "the system would take it away")
    try same(try await desk.edit("f1", name: "z", home: "d"), .trouble(.waits))
    try same(try desk.folder.outbox.sought(), ["f1"], "the other one is in the space")
    try same(try await desk.comesBack("d").id, "d")
    desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/d")
    desk.clock.sleep(60)
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), ["f1"])
  }
  test("what was erased in a folder that is back is looked for also when the process ended just then") { _ in
    let words = Phrases(.en)
    // The list is written down, and nothing else. Or it is not the end of the process.
    for isKilled in [true, false] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      let seq = try desk.folder.mirror.cursor!
      desk.space.erase("f1")
      desk.space.change("d", ["state": "active"])
      if isKilled {
        let news = try rows(["f1", "d"].map { desk.space.rows[$0]! })
        try same(try desk.folder.mirror.apply(epoch: epoch, prev: seq, seq: seq + 2, items: news), .applied)
        desk.space.lose = { _, _ in .request }
        desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/d")
        try await desk.open()
        try same(try await desk.folder.changes(since: since, words)?.gone, [], "the system would take it away")
        try same(try desk.folder.owed(), ["f1"], "it is not looked for at once")
      } else {
        try await desk.hear()
        try same(try await desk.edit("f1", name: "z", home: "d"), .trouble(.waits))
      }
    }
  }
  test("the first to hear that a folder is back may be a question about a file that was erased in it") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    desk.space.erase("f1")
    try await desk.hear()
    // Nobody tells this Mac of it: it hears so with the answer to that very question.
    desk.space.change("d", ["state": "active"])
    do {
      let face = try await desk.folder.face(of: "f1", words)
      try check(face != nil, "the system would take the last copy away")
    } catch SpaceFolder.Trouble.waits {}
    try same(try desk.folder.mirror.isLive("d"), true, "it has not asked the space")
    try same(try desk.folder.outbox.seeks("f1"), true)
  }
  test("what was erased in a folder taken out of the trash is looked for also when the answer is lost") { _ in
    let words = Phrases(.en)
    // The answer itself, or the list that it does not join.
    for path in ["/items/restore", "/changes"] {
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      desk.space.erase("f1")
      if path != "/changes" { _ = try await desk.folder.changes(since: since, words) }
      try desk.putBack(["e": "g/e"], ["f0": "g/e"])
      func comes() async throws -> SpaceFolder.Reply {
        try await desk.edit("e", parent: "g", home: "d", isFolder: true)
      }
      desk.space.lose = { _, asked in asked.path == path ? .answer : nil }
      try same(try await comes(), .trouble(.unreachable), path)
      try same(desk.space.state("e"), "active", path)
      // The news come before the system asks again.
      desk.space.lose = { _, _ in nil }
      for _ in 0..<2 {
        try same(try await desk.folder.changes(since: since, words)?.gone, [], "\(path): the system would take it away")
        try same(try await desk.edit("f1", name: "z", home: "e"), .trouble(.waits), path)
        desk.clock.sleep(41)
      }
      try same(try desk.folder.outbox.restoring(), [], "\(path): the search would begin anew each time")
      try same(try shown(try await comes()).parentId, "g", path)
      desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/g/e")
      desk.clock.sleep(60)
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f1"], path)
    }
  }
  test("a file that is back in the space does not wait to go there") { _ in
    let words = Phrases(.en)
    for path in ["/items/restore", "/changes"] {
      let desk = try await Desk(try Place(), files(2) + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try await desk.throwAway("f0")
      let since = try desk.folder.anchor()!.text
      desk.space.erase("f1")
      desk.space.lose = { _, asked in asked.path == path ? .answer : nil }
      try same(try await desk.edit("f0", parent: "root", isFromTrash: true), .trouble(.unreachable), path)
      // With only the list lost, the answer itself has said that it is back.
      try same(try desk.folder.outbox.count(), path == "/changes" ? 0 : 1, path)
      desk.space.lose = { _, _ in nil }
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.outbox.count(), 0, "\(path): Soty would not let the person sign out")
      try same(desk.space.state("f0"), "active", path)
    }
  }
  test("from one folder in the trash to another nothing comes back") { _ in
    let words = Phrases(.en)
    for (isErased, isFound) in [(false, true), (true, true), (true, false)] {
      let what = "\(isErased) \(isFound)"
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("x", in: "d", "folder"), row("y", in: "d", "folder"), row("g", "folder"), row("f0", in: "x")]
          + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      if isFound { desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash") }
      try await desk.throwAway("d")
      if isErased { desk.space.erase("f0") }
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
      let asked = desk.space.asked.count
      // While the system is busy nobody knows whether that one is out of there.
      if !isErased { try same(try await desk.edit("f0", parent: "y", home: "y"), .trouble(.waits), what) }
      try same(desk.space.asked.count, asked, what)
      // It can say so a moment later.
      var looks = 0
      desk.seeks = { id in
        if id == "y" { looks += 1 }
        if looks == 2 { desk.live["y"] = desk.place.file(".Trash/d/y") }
      }
      let reply = try await desk.edit("f0", parent: "y", home: "y")
      desk.seeks = { _ in }
      if isFound {
        try same([try shown(reply).id, try shown(reply).parentId], ["f0", "x"], what)
      } else {
        try same(reply, .trouble(.waits), "the system would take the last copy away")
      }
      try same(desk.tree(), ["/g"], what)
      try same(desk.space.asked.count, asked, what)
      if !isFound { continue }
      // Out of there with the folder. The system may name the file first.
      try desk.putBack(["y": "g/y"], ["f0": "g/y"])
      if !isErased {
        if case .item = try await desk.edit("f0", parent: "y", home: "y") { try check(false, "it would go back there") }
      }
      _ = try shown(try await desk.edit("y", parent: "g", home: "d", isFolder: true))
      _ = try shown(try await desk.edit("f0", parent: "y", home: "y"))
      try same(desk.tree(), ["/g", "/g/y", "/g/y/f0"], what)
    }
    // What was written into it as well is nowhere else.
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("y", in: "d", "folder"), row("f0", in: "d")] + files(9, prefix: "h"))
    try await desk.throwAway("d")
    desk.live["y"] = desk.place.file(".Trash/d/y")
    _ = try await desk.edit("f0", parent: "y", file: try desk.file("new"), base: "v1", home: "y")
    try same(desk.space.uploads.count, 0, "nobody is to have it back")
    try same(try desk.folder.outbox.isBehind("f0"), true, "what was written last is nowhere else")
  }
  test("what somebody deletes from a folder that is back is not looked for") { _ in
    let words = Phrases(.en)
    // The folder comes back here, and this Mac does not hear the rest. Or it comes back in Soty, and all is heard at once.
    for isHere in [true, false] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(3, in: "d") + files(9, prefix: "h"))
      for id in ids(0..<3) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      desk.space.erase("f1")
      try desk.putBack(["d": "d"], ["f0": "d", "f1": "d", "f2": "d"])
      if isHere {
        desk.space.lose = { _, asked in asked.path == "/changes" ? .request : nil }
        try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
      } else {
        desk.space.change("d", ["state": "active"])
      }
      desk.space.erase("f2")
      desk.space.lose = { _, _ in nil }
      try same(try await desk.folder.changes(since: since, words)?.gone, ["f2"], "\(isHere)")
      desk.clock.sleep(60)
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f1"], "\(isHere)")
    }
  }
  test("with a hole in the list nobody says that a file was deleted from a folder that is back") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    let since = try desk.folder.anchor()!.text
    desk.space.erase("h0")
    try desk.putBack(["d": "d"], [:])
    desk.space.lose = { _, asked in asked.path == "/changes" ? .request : nil }
    try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
    // It went to the trash once more, and this Mac hears only of what was erased there.
    desk.space.change("d", ["state": "trashed"])
    desk.space.erase("f1")
    let seq = desk.space.rows["f1"]!["seq"] as! Int
    let news = try rows([desk.space.rows["f1"]!])
    try same(try desk.folder.mirror.apply(epoch: epoch, prev: seq - 1, seq: seq, items: news), .gap)
    try check(
      try await desk.folder.changes(since: since, words)?.gone.contains("f1") != true, "the system would take it away")
    // Meanwhile the search goes on.
    desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/d")
    desk.clock.sleep(60)
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.outbox.stay(of: "f1")?.stay, .kept, "nobody has looked for it")
    desk.space.change("d", ["state": "active"])
    desk.space.lose = { _, _ in nil }
    try same(try await desk.folder.changes(since: since, words)?.gone.contains("f1"), false)
    try same(try desk.folder.owed(), ["f1"])
  }
  test("what is not looked for any more is struck off at once") { _ in
    let desk = try await Desk(try Place(), files(2))
    let database = desk.folder.outbox.database
    try database.transaction { for n in 0..<300 { _ = try desk.folder.outbox.misses("n\(n)", now: start) } }
    func pages(_ how: String) throws -> Int {
      try database.rows("pragma wal_checkpoint(\(how))") { $0.int(1) }.first ?? 0
    }
    _ = try pages("truncate")
    try await desk.folder.keepLastCopies()
    try same(try desk.folder.outbox.sought(), [])
    let written = try pages("passive")
    try check(written > 0 && written < 100, "\(written): the disk is waited for at each of them")
  }
  test("what was erased in a folder in the trash is held also after a new list") { _ in
    let words = Phrases(.en)
    // The old list may say that it was erased, or may not.
    for isHeard in [true, false] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      desk.space.erase("f1")
      if isHeard { try await desk.hear() }
      desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
      try await desk.hear()
      try same(try desk.folder.mirror.way("f1"), ["f1"], "the list names it no more")
      do {
        let face = try await desk.folder.face(of: "f1", words)
        try check(face != nil, "\(isHeard): the system would take the last copy away")
      } catch SpaceFolder.Trouble.waits {}
      let since = try desk.folder.anchor()!.text
      desk.space.change("d", ["state": "active"])
      _ = try await desk.folder.changes(since: since, words)
      try same(try await desk.edit("f1", name: "z", home: "d"), .trouble(.waits), "\(isHeard)")
      desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/d")
      desk.clock.sleep(60)
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f1"], "\(isHeard)")
    }
  }
  test("a file is looked for from the beginning also when a new list came while its folder lay in the trash") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    desk.space.erase("f1")
    try await desk.hear()
    try desk.putBack(["d": "d"], ["f0": "d"])
    try same(try await desk.comesBack("d").id, "d")
    var since = try desk.folder.anchor()!.text
    func look(_ times: Int) async throws {
      for _ in 0..<times {
        desk.clock.sleep(3601)
        _ = try await desk.folder.changes(since: since, words)
      }
    }
    try await look(12)
    desk.live["d"] = nil
    try await desk.hear()
    try await desk.throwAway("d")
    try await look(30)
    desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
    try await desk.hear()
    since = try desk.folder.anchor()!.text
    desk.space.change("d", ["state": "active"])
    try await look(3)
    try same(try await desk.edit("f1", name: "z", home: "d"), .trouble(.waits))
    desk.live["f1"] = try desk.lies("f1", "f1", in: "folder/d")
    try await look(1)
    try same(try desk.folder.owed(), ["f1"])
  }
  test("what has gone to the space anew does not lie in the trash again after a new list") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(
      try Place(),
      [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder"), row("f0", in: "e")] + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
    try await desk.throwAway("d")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
    for id in ["e", "f0"] { desk.space.erase(id) }
    try await desk.hear()
    try desk.putBack(["e": "g/e"], ["f0": "g/e"])
    let new = try shown(try await desk.edit("e", parent: "g", home: "d", isFolder: true)).id
    try check(new != "e", "it has not gone there anew")
    desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
    try await desk.hear()
    try same(try desk.folder.outbox.kept(in: "d"), [], "it would go with the trash")
    try same(try desk.folder.outbox.kept(in: new), ["f0"])
    // The trash is emptied, and the system is too busy to say where the file is.
    desk.live["f0"] = nil
    try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed)
    try same(try desk.folder.outbox.kept(in: new), ["f0"], "the system would take the last copy away")
  }
  test("a file goes with the trash only when its folder lies there still") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(
      try Place(),
      [row("d", "folder"), row("e", in: "d", "folder"), row("p", "folder"), row("g", in: "p", "folder"), row("f0", in: "e")]
        + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
    try await desk.throwAway("d")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
    for id in ["e", "f0"] { desk.space.erase(id) }
    try await desk.hear()
    try desk.putBack(["e": "p/g/e"], ["f0": "p/g/e"])
    _ = try shown(try await desk.edit("e", parent: "g", home: "d", isFolder: true))
    // Somebody moves the folder out of the one that is thrown away then.
    desk.space.change("g", ["parentId": "root"])
    try await desk.hear()
    desk.live["f0"] = nil
    try await desk.throwAway("p")
    try same(try await desk.folder.remove("p", named: "p", .erase, base: nil, fromTrash: true), .removed)
    try same(try desk.folder.outbox.stay(of: "f0")?.stay, .kept, "the system would take the last copy away")
  }
  test("where a file lay is known after a new list also when the trash it came from is empty") { _ in
    let words = Phrases(.en)
    // The space has the folder again and nobody has heard it, or has erased it and nobody could ask for a new one yet.
    for isErased in [false, true] {
      let what = "\(isErased)"
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      // A file that was found says where the person has taken the folder. Without one only the open question is left.
      if isErased { desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash") }
      try await desk.throwAway("d")
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
      desk.space.erase("f1")
      if isErased { desk.space.erase("e") }
      try await desk.hear()
      try desk.putBack(["e": "g/e"], isErased ? ["f0": "g/e"] : [:])
      desk.space.lose = { _, asked in
        isErased ? .request : asked.path == "/items/restore" ? .answer : nil
      }
      try same(try await desk.edit("e", parent: "g", home: "d", isFolder: true), .trouble(.unreachable), what)
      desk.space.lose = { _, _ in nil }
      try same(try desk.folder.outbox.allTaken(), ["e"], what)
      try same(try desk.folder.outbox.restoring(), isErased ? [] : ["e"], what)
      try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed, what)
      desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
      try await desk.hear()
      try same(try desk.folder.mirror.way("f1"), ["f1"], "the list names it no more")
      try same(
        try await desk.edit("f1", name: "z", home: "e"), .trouble(.waits), "\(what): the system would take it away")
    }
  }
  test("the news do not take away what another process has just heard of") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    let since = try desk.folder.anchor()!.text
    let prev = try desk.folder.mirror.cursor!
    desk.space.erase("f1")
    desk.space.change("d", ["state": "active"])
    let news = try rows(["f1", "d"].map { desk.space.rows[$0]! })
    // This one has no connection. The other one has written the list, and has not looked through the folder yet.
    desk.space.lose = { _, _ in .request }
    var applied: Mirror.Applied?
    // Both files are looked for at the same time.
    desk.seeks = { id in
      guard id == "f0", applied == nil else { return }
      applied = try? desk.folder.mirror.apply(epoch: epoch, prev: prev, seq: prev + 2, items: news)
    }
    desk.clock.sleep(60)
    let gone = try await desk.folder.changes(since: since, words)?.gone
    try same(applied, .applied, "nobody has written the list meanwhile")
    try same(gone, [], "the system would take the last copy away")
  }
  test("what somebody deletes with a folder in one that is back is not looked for") { _ in
    let words = Phrases(.en)
    // A large folder is erased in parts, and it goes after its files.
    for order in [["x", "f0"], ["f0", "x"]] {
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("x", in: "d", "folder"), row("f0", in: "x"), row("f1", in: "x")] + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      // This one was erased in the trash.
      desk.space.erase("f1")
      desk.space.change("d", ["state": "active"])
      try desk.putBack(["d": "d", "x": "d/x"], ["f0": "d/x", "f1": "d/x"])
      for id in order { desk.space.erase(id) }
      try same(try await desk.folder.changes(since: since, words)?.gone, ["f0"], "\(order)")
      desk.clock.sleep(60)
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f1"], "\(order)")
    }
  }
  test("what the person takes out of the trash is kept also when nobody has found it yet") { _ in
    let words = Phrases(.en)
    // The question whether it is back is lost, or what follows the answer that Soty has erased it: the news, or the
    // request for a new folder. Then the outer folder is back in Soty and somebody has erased this one in it. Or the
    // trash of this Mac is emptied, and later that of Soty.
    let lost = [("/items/restore", true), ("/changes", true), ("/folders", true), ("/items/restore", false)]
    for (path, isBack) in lost {
      // With its folder, or by itself.
      for id in ["e", "f1"] where path != "/folders" || id == "e" {
        let what = "\(path) \(isBack) \(id)"
        let desk = try await Desk(
          try Place(),
          [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
        for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
        try await desk.throwAway("d")
        let since = try desk.folder.anchor()!.text
        func erased() {
          if isBack { desk.space.change("d", ["state": "active"]) }
          for id in (isBack ? [] : ["d"]) + ["e", "f0", "f1"] { desk.space.erase(id) }
        }
        if path != "/items/restore" { erased() }
        if id == "e" { try desk.putBack(["e": "g/e"], [:]) }
        func comes() async throws -> SpaceFolder.Reply {
          try await desk.edit(id, parent: "g", home: id == "e" ? "d" : "e", isFolder: id == "e")
        }
        desk.space.lose = { _, asked in asked.path == path ? .request : nil }
        try same(try await comes(), .trouble(.unreachable), what)
        desk.space.lose = { _, _ in nil }
        try same(try desk.folder.outbox.stays().filter { $0.value.isKept }.isEmpty, true, "\(what): one was found")
        if !isBack {
          try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed, what)
        }
        if path == "/items/restore" { erased() }
        let gone = try await desk.folder.changes(since: since, words)?.gone ?? []
        let held = id == "e" ? ["e", "f0", "f1"] : ["f1"]
        try same(gone.filter(held.contains), [], "\(what): the system would take the last copies away")
        if id == "f1" { try same(try await comes(), .trouble(.waits), what) }
        for file in held where file != "e" { desk.live[file] = try desk.lies(file, file, in: id == "e" ? "folder/g/e" : "folder/g") }
        if id == "f1" {
          let row = try shown(try await comes())
          try same([row.parentId, row.name], ["g", "f1"], what)
          try check(row.id != "f1", "\(what): Soty has erased that one")
          continue
        }
        desk.clock.sleep(60)
        _ = try await desk.folder.changes(since: since, words)
        try same(try desk.folder.owed(), Set(ids(0..<2)), what)
      }
    }
  }
  test("what the person takes out of the trash is held also when its content is not on this disk") { _ in
    let words = Phrases(.en)
    // By itself, or with its folder. The space hears of it only after the news that Soty has erased it.
    for id in ["f0", "e"] {
      let desk = try await Desk(
        try Place(), [row("e", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
      for id in ids(0..<2) {
        try desk.folder.outbox.setBase(of: id, to: "v1")
        desk.live[id] = try desk.lies(id, "", in: ".Trash")
      }
      desk.distant = ["f0", "f1"]
      try await desk.throwAway(id)
      try await desk.folder.keepLastCopies()
      try same(try desk.folder.outbox.stay(of: "f0")?.stay, .empty, id)
      let since = try desk.folder.anchor()!.text
      desk.space.lose = { _, asked in asked.path == "/items/restore" ? .request : nil }
      let isFolder = id == "e"
      try same(try await desk.edit(id, parent: "g", home: isFolder ? "root" : "e", isFolder: isFolder), .trouble(.unreachable), id)
      desk.space.lose = { _, _ in nil }
      for one in isFolder ? ["e", "f0", "f1"] : ["f0"] { desk.space.erase(one) }
      let gone = try await desk.folder.changes(since: since, words)?.gone ?? []
      try same(gone.contains(id), false, "\(id): the system would take away what the person has just taken out")
    }
  }
  test("what the person takes out of the trash and lays back into it does not come back") { _ in
    let words = Phrases(.en)
    // Before the space has heard of anything, or it has brought that back and its answer was lost. Then it may refuse to
    // throw it away once more. Or Soty has erased it.
    for id in ["f0", "e"] {
      for (lost, isErased, isKept, isHeard, isEmpty) in [
        (FakeSpace.Loss.request, false, false, false, false), (.answer, false, false, false, false),
        (.answer, false, false, true, false), (.answer, false, true, false, false), (.answer, false, true, true, false),
        (.request, true, false, false, false), (.request, false, false, false, true), (.answer, false, false, false, true),
      ] {
        let what = "\(id) \(lost) \(isErased) \(isKept) \(isHeard) \(isEmpty)"
        let isFolder = id == "e"
        let desk = try await Desk(
          try Place(),
          [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder"), row("f0", in: "e")] + files(9, prefix: "h"))
        if !isEmpty { try desk.folder.outbox.setBase(of: "f0", to: "v1") }
        try await desk.throwAway("d")
        desk.live["d"] = desk.place.file(".Trash/d")
        desk.space.lose = { _, asked in asked.path == "/items/restore" ? lost : nil }
        let out = try await desk.edit(id, parent: "g", home: isFolder ? "d" : "e", isFolder: isFolder)
        try same(out, .trouble(.unreachable), what)
        try same(try desk.folder.outbox.taken(id), isEmpty ? nil : "g", what)
        desk.space.lose = { _, _ in nil }
        if isErased { for one in isFolder ? ["e", "f0"] : ["f0"] { desk.space.erase(one) } }
        desk.space.mayDelete = !isKept
        func layBack() async throws -> SpaceFolder.Reply {
          try await desk.edit(id, parent: "d", base: isFolder ? "folder" : "v1", home: "d", isFolder: isFolder)
        }
        if lost == .answer {
          // The person has no connection yet, and the news may come before the system asks once more.
          desk.space.lose = cut
          try same(try await layBack(), .trouble(.unreachable), what)
          desk.space.lose = { _, _ in nil }
          if isHeard { try await desk.hear() }
          // The system asks until it has an answer, also before anything is decided.
          for _ in 0..<2 { try same(try await layBack(), .trouble(.waits), what) }
          try await desk.settle()
        }
        let reply = try await layBack()
        if isKept {
          guard case .back(let row, _) = reply else { throw Broken(description: "\(what): \(reply)") }
          try same([row.id, row.state.rawValue], [id, "active"], what)
          // The person tries it once more.
          try same(try await layBack(), .trouble(.waits), what)
          try await desk.settle()
          guard case .back = try await layBack() else { throw Broken(description: "\(what): only once") }
          try same(try desk.folder.isInTrash(id), false, what)
          continue
        }
        let thrown = try shown(reply)
        try same([thrown.id, thrown.kind.rawValue], [id, isFolder ? "folder" : "file"], what)
        try same(try desk.folder.isInTrash(id), true, what)
        try same(desk.tree(), ["/g"], "\(what): what was thrown away is there for everybody")
        try same(try desk.folder.outbox.restoring(), [], what)
        let news = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
        try same(news?.gone.contains(id), false, what)
      }
    }
  }
  test("what has gone to the space anew and is laid back into the trash does not stay there") { _ in
    // Nobody has heard the answer, the space never had the content, or all was well.
    for (id, isHeard, isThere) in [("e", false, true), ("e", true, true), ("f0", false, true), ("f0", false, false)] {
      let what = "\(id) \(isHeard) \(isThere)"
      let isFolder = id == "e"
      let place = try Place()
      let mine = try place.content("mine").id
      let desk = try await Desk(
        place,
        [
          row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder"),
          row("f0", in: "e", contentV: mine).merging(["size": 4]) { $1 },
        ] + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: mine)
      try await desk.throwAway("d")
      desk.live["d"] = desk.place.file(".Trash/d")
      for id in ["f0", "e"] { desk.space.erase(id) }
      if isThere { desk.space.erased = [mine: 4] }
      try await desk.hear()
      desk.space.lose = { _, asked in !isHeard && ["/folders", "/uploads"].contains(asked.path) ? .answer : nil }
      if !isFolder { desk.live["f0"] = try desk.lies("f0", "mine", in: "folder/g") }
      let out = try await desk.edit(id, parent: "g", home: isFolder ? "d" : "e", isFolder: isFolder)
      if isHeard { _ = try shown(out) } else { try same(out, .trouble(.unreachable), what) }
      try same(desk.tree(), isThere ? ["/g", "/g/\(id)"] : ["/g"], "\(what): the space has it")
      func layBack() async throws -> SpaceFolder.Reply {
        try await desk.edit(id, parent: "d", base: isFolder ? "folder" : mine, home: "d", isFolder: isFolder)
      }
      if !isHeard {
        // At once, then without a connection, and in the end the space says what has become of it.
        try same(try await layBack(), .trouble(.rests), what)
        desk.space.lose = cut
        desk.clock.sleep(3600)
        try same(try await layBack(), .trouble(.unreachable), what)
        desk.space.lose = { _, _ in nil }
        desk.clock.sleep(3600)
      }
      if isThere {
        try same(try await layBack(), .trouble(.waits), what)
        try await desk.settle()
      }
      // However often the system asks.
      for _ in 0..<2 { _ = try shown(try await layBack()) }
      try same(desk.tree(), ["/g"], "\(what): what was thrown away is there for everybody")
    }
  }
  test("what lay nowhere in the trash of this Mac is not brought back on its way there") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("t", "folder"), row("f0", in: "d"), row("f1")] + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f1", to: "v1")
    try await desk.throwAway("t")
    desk.live["t"] = desk.place.file(".Trash/t")
    // Somebody else has thrown it away, and here it lies in its place.
    desk.space.change("d", ["state": "trashed"])
    try await desk.hear()
    _ = try shown(try await desk.edit("d", parent: "t", isFolder: true))
    try same(desk.space.count("/items/restore"), 0)
    // Written into and laid there at once: the space has that too, and then it goes.
    let file = try desk.file("new")
    try same(try await desk.edit("f1", parent: "t", file: file, base: "v1"), .trouble(.waits))
    try same(desk.space.uploads.count, 1)
    try await desk.settle()
    _ = try shown(try await desk.edit("f1", parent: "t", file: file, base: "v1"))
    try same(desk.tree(), [])
  }
  test("what is thrown away out of a folder on its way back does not come back with it") { _ in
    // Into the trash or into a folder that lies there, and with nothing of it on this disk.
    for (isEmpty, isInside) in [(false, false), (true, false), (false, true), (true, true)] {
      let what = "\(isEmpty) \(isInside)"
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("t", "folder"), row("f0", in: "d")] + files(9, prefix: "h"))
      if !isEmpty { try desk.folder.outbox.setBase(of: "f0", to: "v1") }
      try await desk.throwAway("t")
      desk.live["t"] = desk.place.file(".Trash/t")
      try await desk.throwAway("d")
      func throwAway() async throws -> SpaceFolder.Reply {
        isInside ? try await desk.edit("f0", parent: "t", home: "d") : try await desk.remove(["f0"])[0]
      }
      desk.space.lose = { _, asked in asked.path == "/items/restore" ? .request : nil }
      try same(
        try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable), what)
      try same(try desk.folder.outbox.taken("d"), isEmpty ? nil : "root", what)
      try same(try await throwAway(), .trouble(.waits), what)
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      _ = try shown(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true))
      try same(try await throwAway(), .trouble(.waits), what)
      try await desk.settle()
      _ = try shown(try await throwAway())
      try same(desk.tree(), ["/d"], what)
    }
  }
  test("what lay in a folder that is in the trash again waits for nothing") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder"), row("f0", in: "d")] + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try await desk.throwAway("d")
    desk.space.instead["/items/restore"] = [.refused(403, "NO_DELETE")]
    guard case .trouble = try await desk.edit("d", parent: "g", isFolder: true) else {
      throw Broken(description: "the space has not refused it")
    }
    try same(try desk.folder.outbox.taken("d"), "g")
    try await desk.throwAway("g")
    _ = try shown(try await desk.remove(["f0"])[0])
  }
  test("what was written last goes to the trash as the new file it has become") { _ in
    // The answer was lost, or only the system has not heard it. Or somebody has erased the new one since.
    for (isHeard, isErased) in [(false, false), (true, false), (false, true)] {
      let what = "\(isHeard) \(isErased)"
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
      desk.space.change("f0", ["state": "trashed"])
      try await desk.hear()
      if !isHeard { desk.space.lose = cutAtTheEnd() }
      let sent = try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")
      if isHeard { _ = try shown(sent) } else { try same(sent, .trouble(.unreachable), what) }
      desk.space.lose = { _, _ in nil }
      try same(desk.tree(), ["/d", "/d/f0"], what)
      desk.clock.sleep(60)
      if isErased {
        let new = desk.space.live().first { $0["parentId"] as? String == "d" }?["id"] as? String ?? ""
        desk.space.erase(new)
        // The space says so for a month to whoever asks again under the same number.
        try await desk.hear()
        let answer = change([], prev: 0, seq: 0, epoch: epoch).merging(
          ["done": true, "repeat": true, "item": gone(new, seq: 0)]) { $1 }
        desk.space.instead["/uploads"] = [.ok(answer), .ok(answer)]
        try same(try await desk.remove(["f0"]), [.trouble(.unreachable)], what)
      } else {
        try same(try await desk.remove(["f0"]), [.trouble(.waits)], what)
        try await desk.settle()
      }
      _ = try shown(try await desk.remove(["f0"])[0])
      try same(desk.tree(), ["/d"], what)
    }
  }
  test("a file of somebody else in the place of one that went anew stays when that one is thrown away") { _ in
    // Theirs holds something else, or what the person has written too. The system may not have heard of the new number.
    // Or it is busy and cannot say where theirs lies.
    for way in 0..<16 {
      let (isSame, isHeard, isEmptied, isBusy) = (way & 1 > 0, way & 2 > 0, way & 4 > 0, way & 8 > 0)
      let what = "\(isSame) \(isHeard) \(isEmptied) \(isBusy)"
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
      desk.space.change("f0", ["state": "trashed"])
      desk.space.make([row("e", in: "d", name: "f0", contentV: isSame ? try desk.place.content("last").id : "v7")])
      try await desk.hear()
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
      if !isBusy { desk.live["e"] = try desk.lies("e", "theirs") }
      if !isHeard { desk.space.lose = cutAtTheEnd() }
      let sent = try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")
      if isHeard { _ = try shown(sent) } else { try same(sent, .trouble(.unreachable), what) }
      desk.space.lose = { _, _ in nil }
      try same(desk.tree(), isSame ? ["/d", "/d/f0"] : ["/d", "/d/f0", "/d/f0 2"], what)
      desk.clock.sleep(60)
      if isEmptied { desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash") }
      for turn in 0..<3 {
        let reply = try await desk.folder.remove(
          "f0", named: "f0", isEmptied ? .erase : .trash, base: "v1", fromTrash: isEmptied)
        if case .back = reply { throw Broken(description: "\(what): \(reply)") }
        // Theirs is not asked about, and so nothing waits for an answer.
        if isSame || turn > 0, case .trouble = reply { throw Broken(description: "\(what) \(turn): \(reply)") }
        try await desk.settle()
        try await desk.hear()
      }
      try same(desk.tree(), ["/d", "/d/f0"], what)
      try same(desk.space.live().contains { $0["id"] as? String == "e" }, true, what)
      // Unheard, what was written last lies in the trash of this Mac only.
      try same(try desk.folder.outbox.behind(), isHeard || isEmptied ? [] : [isSame ? "f0" : "new1"], what)
    }
  }
  /// f0 lies here with what the space has refused, and somebody else has thrown it away. With theirs, e, in its place.
  func refusedDesk(theirs: String? = nil) async throws -> Desk {
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
    desk.space.change("f0", ["state": "trashed"])
    if let theirs { desk.space.make([row("e", in: "d", name: "f0", contentV: theirs)]) }
    try await desk.hear()
    return desk
  }
  test("what the news have named by itself is not thrown away with the old one, however busy the system is") { _ in
    // In the trash, or out of it for good.
    for isEmptied in [false, true] {
      let desk = try await refusedDesk()
      // The system has not heard the answer, and then the new one comes with the news. Nobody says where it lies.
      let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id
      try await desk.hear()
      if isEmptied { desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash") }
      for turn in 0..<2 {
        let reply = try await desk.folder.remove(
          "f0", named: "f0", isEmptied ? .erase : .trash, base: "v1", fromTrash: isEmptied)
        if case .trouble = reply { throw Broken(description: "\(isEmptied) \(turn): \(reply)") }
        try await desk.settle()
        try await desk.hear()
      }
      try same(desk.space.live().contains { $0["id"] as? String == new }, true, "\(isEmptied)")
    }
  }
  test("the same content that comes once more is not laid beside the file it had gone into") { _ in
    let place = try Place()
    let desk = try await refusedDesk(theirs: try place.content("last").id)
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
    // The answer never came, and somebody else has written into theirs since. This Mac shows it as it was.
    desk.live["e"] = try desk.lies("e", "much more than that")
    desk.space.change("e", ["contentV": "v8"])
    try await desk.hear()
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
    try same(desk.tree(), ["/d", "/d/f0"])
    try same(desk.space.live().first { $0["id"] as? String == "e" }?["contentV"] as? String, "v8")
    // Out of the trash it is what the person wants to have.
    desk.space.erase("f0")
    try await desk.hear()
    desk.live["f0"] = try desk.lies("f0", "last")
    let back = try shown(
      try await desk.edit("f0", parent: "d", file: desk.live["f0"], base: "v1", home: "d", isFromTrash: true))
    try same(back.contentV, try desk.place.content("last").id)
    try same(desk.tree(), ["/d", "/d/f0", "/d/f0 2"])
  }
  /// Somebody else writes into it, and the system brings that by its number, before it has asked for the news.
  func brings(_ id: String, _ text: String, _ desk: Desk) async throws {
    let version = try desk.place.content(text).id
    desk.space.change(id, ["contentV": version])
    let temporary = desk.place.file("temporary")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    let storage = Storage([{ _, file in try Storage.add(text, to: file) }])
    _ = try await desk.folder.content(of: id, into: temporary, loader: storage, site: nil)
  }
  test("what comes from somebody else while a file is being read is not written over") { _ in
    let desk = try await refusedDesk()
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id
    // The answer never came, and the person has gone on writing.
    desk.live["f0"] = try desk.lies("f0", "last and more")
    desk.reads = {
      desk.reads = {}
      _ = try await desk.folder.refresh()
      try await brings(new, "theirs", desk)
    }
    // The system asks again by itself, and nobody has to ring.
    try same(
      try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable))
    let their = try desk.place.content("theirs").id
    try same(desk.space.live().first { $0["id"] as? String == new }?["contentV"] as? String, their)
    let own = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    try same(own.contentV, try desk.place.content("last and more").id)
    try same(desk.space.live().first { $0["id"] as? String == new }?["contentV"] as? String, their)
    try same(desk.tree(), ["/d", "/d/f0", "/d/f0 2"])
    try same(try desk.folder.board.state().problems, [])
  }
  test("what the system has brought by its new number is not written over with the old file") { _ in
    let desk = try await refusedDesk()
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id
    // The answer never came, and the system is too busy to say where the new one lies.
    try await brings(new, "theirs", desk)
    // The very content that has gone there needs no place beside it, and what the person has written since does.
    for (text, tree) in [("last", ["/d", "/d/f0"]), ("last and more", ["/d", "/d/f0", "/d/f0 2"])] {
      desk.live["f0"] = try desk.lies("f0", text)
      for _ in 0..<2 {
        _ = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
        try same(
          desk.space.live().first { $0["id"] as? String == new }?["contentV"] as? String,
          try desk.place.content("theirs").id, text)
        try same(desk.tree(), tree, text)
      }
    }
  }
  test("a file of somebody else that goes while the same is being read does not take the old one along") { _ in
    for isErased in [false, true] {
      let place = try Place()
      let desk = try await refusedDesk(theirs: try place.content("last").id)
      try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
      // The answer never came.
      desk.reads = {
        desk.reads = {}
        if isErased { desk.space.erase("e") } else { desk.space.change("e", ["state": "trashed"]) }
        _ = try await desk.folder.refresh()
      }
      let own = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
      try same(own.id == "e", false, "\(isErased)")
      try same(own.contentV, try desk.place.content("last").id)
      try same(desk.space.state(own.id), "active")
      try same(desk.tree(), ["/d", "/d/f0"])
    }
  }
  test("what went to the space anew and is thrown away while the same is being read goes there once more") { _ in
    for isErased in [false, true] {
      let desk = try await refusedDesk()
      let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id
      // The answer never came.
      desk.reads = {
        desk.reads = {}
        if isErased { desk.space.erase(new) } else { desk.space.change(new, ["state": "trashed"]) }
        _ = try await desk.folder.refresh()
      }
      try same(
        try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable), "\(isErased)")
      let own = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
      try same(own.id == new, false, "\(isErased)")
      try same(own.contentV, try desk.place.content("last").id)
      try same(desk.space.state(own.id), "active")
    }
  }
  test("the same bytes are not the answer when somebody else has written meanwhile") { _ in
    let desk = try await refusedDesk()
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    // Under its own number, and only saved once more.
    desk.reads = {
      desk.reads = {}
      desk.space.change(new.id, ["contentV": "v8"])
      _ = try await desk.folder.refresh()
    }
    let save = { try await desk.edit(new.id, file: desk.live["f0"], base: new.contentV, home: "d") }
    try same(try await save(), .trouble(.unreachable))
    let reply = try await save()
    guard case .item(let theirs, fetch: true) = reply else { throw Broken(description: "\(reply)") }
    try same([theirs.id, theirs.contentV], [new.id, "v8"])
    try same(desk.tree(), ["/d", "/d/f0"])
  }
  test("what is written into a file of somebody else while the same is being read is brought here") { _ in
    let place = try Place()
    let desk = try await refusedDesk(theirs: try place.content("last").id)
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
    // The answer never came.
    desk.reads = {
      desk.reads = {}
      desk.space.change("e", ["contentV": "v8"])
      _ = try await desk.folder.refresh()
    }
    let reply = try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")
    guard case .item(let theirs, fetch: true) = reply else { throw Broken(description: "\(reply)") }
    try same([theirs.id, theirs.contentV], ["e", "v8"])
    try same(desk.tree(), ["/d", "/d/f0"])
  }
  test("the news count as heard even when nothing can be written down about them") { _ in
    let desk = try await refusedDesk()
    _ = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    desk.space.change("h0", ["name": "z"])
    _ = try await desk.folder.refresh()
    try Database(desk.place.folder.appendingPathComponent("outbox.sqlite")).run("drop table guests")
    let anchor = try desk.folder.anchor()!
    try desk.folder.heard(anchor)
    try same(try Mirror(folder: desk.place.folder).told, anchor.seq)
  }
  test("what the system has not heard of goes to the trash with the old one") { _ in
    let desk = try await refusedDesk()
    let before = try desk.folder.anchor()!
    // The answer never came, and the system has only got to where it had asked from.
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id
    _ = try await desk.folder.refresh()
    try desk.folder.heard(before)
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    _ = try await desk.folder.remove("f0", named: "f0", .trash, base: "v1")
    try await desk.settle()
    try same(desk.space.state(new), "trashed")
  }
  test("a file of somebody else that they rename meanwhile stays when the old one is thrown away") { _ in
    let place = try Place()
    let desk = try await refusedDesk(theirs: try place.content("last").id)
    desk.space.lose = cutAtTheEnd()
    try same(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    // The journal knows it, and the system has not asked for the news yet.
    desk.space.change("e", ["name": "z"])
    _ = try await desk.folder.refresh()
    for _ in 0..<3 {
      try await desk.remove(["f0"])
      try await desk.settle()
      try same(desk.tree(), ["/d", "/d/z"])
      try await desk.hear()
    }
    _ = try shown(try await desk.remove(["f0"])[0])
  }
  test("what became of a file of somebody else later does not go with the one that had gone into it") { _ in
    let place = try Place()
    let desk = try await refusedDesk(theirs: try place.content("last").id)
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    _ = try shown(try await desk.remove(["f0"])[0])
    // Theirs was erased while the person was writing into it.
    desk.live["e"] = try desk.lies("e", "more")
    desk.space.erase("e")
    try await desk.hear()
    let new = try shown(try await desk.edit("e", file: desk.live["e"], base: "v1", home: "d")).id
    desk.live["e"] = nil
    let reply = try await desk.folder.remove("f0", named: "f0", .erase, base: "v1", fromTrash: true)
    try same(reply, .removed)
    try await desk.settle()
    try same(desk.space.live().contains { $0["id"] as? String == new }, true)
  }
  test("a folder that lies here by itself does not go with the one it was") { _ in
    for isEmptied in [false, true] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
      try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      try await desk.hear()
      let new = desk.space.live("folder").first { $0["name"] as? String == "d" }?["id"] as? String ?? ""
      try desk.putBack([new: "d"], [:])
      for id in ["d"] + ids(0..<3) { desk.live[id] = nil }
      let there = desk.live[new]
      for turn in 0..<2 {
        // The system says it only when it has been asked for the fourth time.
        var looks = 0
        desk.live[new] = nil
        desk.seeks = { id in
          if id == new { looks += 1 }
          if looks == 4 { desk.live[new] = there }
        }
        let reply = try await desk.folder.remove(
          "d", named: "d", isEmptied ? .erase : .trash, base: "folder", fromTrash: isEmptied)
        if case .trouble = reply { throw Broken(description: "\(isEmptied) \(turn): \(reply)") }
        try await desk.settle()
      }
      try same(desk.space.live("folder").contains { $0["id"] as? String == new }, true, "\(isEmptied)")
    }
  }
  test("out of the trash, a file is not written over the one of somebody else it had gone into") { _ in
    let place = try Place()
    let desk = try await refusedDesk(theirs: try place.content("last").id)
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "e")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    _ = try shown(try await desk.remove(["f0"])[0])
    // They have written into theirs since, and this Mac has that already.
    desk.space.change("e", ["contentV": "v8"])
    desk.space.erase("f0")
    try await desk.hear()
    try desk.folder.outbox.setBase(of: "e", to: "v8")
    desk.live["f0"] = try desk.lies("f0", "last")
    let back = try shown(
      try await desk.edit("f0", parent: "d", file: desk.live["f0"], base: "v1", home: "d", isFromTrash: true))
    try same(desk.space.live().first { $0["id"] as? String == "e" }?["contentV"] as? String, "v8")
    try same(back.contentV, try desk.place.content("last").id)
    try same(desk.tree(), ["/d", "/d/f0", "/d/f0 2"])
  }
  test("a new file beside one of somebody else that is erased unheard is not asked for once more") { _ in
    // Theirs may have been erased too.
    for isTheirsErased in [false, true] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
      desk.space.change("f0", ["state": "trashed"])
      desk.space.make([row("e", in: "d", name: "f0", contentV: "v7")])
      try await desk.hear()
      desk.space.lose = cutAtTheEnd()
      try same(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      let new = desk.space.live().first { $0["name"] as? String == "f0 2" }?["id"] as? String ?? ""
      let theirs = desk.space.live().first { $0["id"] as? String == "e" } ?? [:]
      desk.space.erase(new)
      if isTheirsErased { desk.space.erase("e") }
      try await desk.hear()
      let answer = change([], prev: 0, seq: 0, epoch: epoch).merging([
        "done": true, "repeat": true, "item": isTheirsErased ? gone("e", seq: 0) : theirs, "conflict": gone(new, seq: 0)
      ]) { $1 }
      desk.space.instead["/uploads"] = [.ok(answer), .ok(answer)]
      try same(try await desk.remove(["f0"]), [.trouble(.unreachable)], "\(isTheirsErased)")
      _ = try shown(try await desk.remove(["f0"])[0])
      try same(desk.tree(), isTheirsErased ? ["/d"] : ["/d", "/d/f0"], "\(isTheirsErased)")
    }
  }
  test("what is laid into the trash again before the space has answered stays there") { _ in
    let desk = try await Desk(try Place(), files(1) + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try await desk.throwAway("f0")
    var isLost = false
    desk.space.lose = { _, asked in
      if isLost || asked.path != "/items/restore" { return nil }
      isLost = true
      return .answer
    }
    var isAgain = false
    desk.meanwhile = {
      if isAgain || !isLost { return }
      isAgain = true
      try await desk.remove(["f0"])
    }
    try same(try await desk.edit("f0", parent: "root", isFromTrash: true), .trouble(.unreachable))
    try check(isAgain, "nobody has asked again")
    try same(try desk.folder.outbox.nameInBin("f0"), "f0", "nobody would hold it there")
    try same(try desk.folder.outbox.isLeaving("f0"), true)
  }
  test("what Soty has erased with its folder is looked for where the person has taken that") { _ in
    let words = Phrases(.en)
    // The new folder has not come to the space, or it is there.
    for isLost in [true, false] {
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
      try await desk.throwAway("d")
      _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
      for id in ["e", "f0", "f1"] { desk.space.erase(id) }
      try await desk.hear()
      try desk.putBack(["e": "g/e"], ["f0": "g/e"])
      desk.space.lose = { _, asked in isLost && asked.path == "/folders" ? .request : nil }
      let reply = try await desk.edit("e", parent: "g", home: "d", isFolder: true)
      if isLost { try same(reply, .trouble(.unreachable)) }
      desk.space.lose = { _, _ in nil }
      try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed)
      try same(
        try await desk.edit("f1", name: "z", home: "e"), .trouble(.waits), "\(isLost): the system would take it away")
    }
  }
  test("the news may answer the question whether a folder is back before the space does") { _ in
    let desk = try await Desk(
      try Place(),
      [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    desk.space.erase("f1")
    try desk.putBack(["e": "g/e"], ["f0": "g/e"])
    // The answer is lost once, and it is asked for again a moment later.
    var isLost = false
    desk.space.lose = { _, asked in
      if isLost || asked.path != "/items/restore" { return nil }
      isLost = true
      return .answer
    }
    desk.meanwhile = { _ = try await desk.folder.refresh() }
    try same(try shown(try await desk.edit("e", parent: "g", home: "d", isFolder: true)).parentId, "g")
    try check(isLost, "nothing was asked")
    try same(try desk.folder.outbox.restoring(), [])
    try same(try desk.folder.outbox.seeks("f1"), true)
  }
  test("nobody asks for ever whether something is back") { _ in
    // The person throws it away for good, or Soty has erased it and it goes there anew.
    for isErased in [false, true] {
      let desk = try await Desk(try Place(), files(1) + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try await desk.throwAway("f0")
      desk.live["f0"] = try desk.lies("f0", "f0")
      desk.space.lose = { _, asked in asked.path == "/items/restore" ? .request : nil }
      func comes() async throws -> SpaceFolder.Reply { try await desk.edit("f0", parent: "root", isFromTrash: true) }
      try same(try await comes(), .trouble(.unreachable), "\(isErased)")
      try same(try desk.folder.outbox.restoring(), ["f0"], "\(isErased)")
      desk.space.lose = { _, _ in nil }
      if isErased {
        desk.space.erase("f0")
        try await desk.hear()
        try check(try shown(try await comes()).id != "f0", "it is gone there")
        desk.space.change("h0", [:])
        try await desk.hear()
      } else {
        try same(try await desk.folder.remove("f0", named: "f0", .erase, base: nil, fromTrash: true), .removed)
      }
      try same(try desk.folder.outbox.restoring(), [], "\(isErased)")
    }
  }
  test("a new list does not change where the person has taken a folder") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(
      try Place(),
      [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
    try await desk.throwAway("d")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
    try desk.putBack(["e": "g/e"], ["f0": "g/e"])
    desk.space.lose = { _, asked in asked.path == "/items/restore" ? .request : nil }
    try same(try await desk.edit("e", parent: "g", home: "d", isFolder: true), .trouble(.unreachable))
    try same(try desk.folder.outbox.kept(in: "g"), ["f0"])
    desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
    try await desk.hear()
    try same(try desk.folder.outbox.kept(in: "g"), ["f0"])
  }
  test("a file nobody finds is known to lie in its folder also after a new list") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("e", in: "d", "folder")] + files(2, in: "e") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    for id in ["f0", "f1", "e"] { desk.space.erase(id) }
    try await desk.hear()
    try desk.putBack(["d": "d", "e": "d/e"], [:])
    try same(try await desk.comesBack("d").id, "d")
    desk.space.instead["/changes"] = [.refused(410, "CURSOR_EXPIRED")]
    try await desk.hear()
    try same(try desk.folder.mirror.way("f0"), ["f0"], "the list names it no more")
    desk.live["d"] = nil
    try await desk.throwAway("d")
    try same(desk.space.state("d"), "trashed")
    let since = try desk.folder.anchor()!.text
    for _ in 0..<30 {
      desk.clock.sleep(3601)
      _ = try await desk.folder.changes(since: since, words)
    }
    try same(Set(try desk.folder.outbox.sought()), ["f0", "f1"], "nobody gives it up while it lies in the trash")
    // Deleted for good with its folder, it is not looked for.
    try same(try await desk.folder.remove("d", named: "d", .erase, base: "folder", fromTrash: true), .removed)
    try same(try desk.folder.outbox.sought(), [])
  }
  test("what the person takes out of a folder in the trash is back in the space") { _ in
    let words = Phrases(.en)
    for id in ["f0", "e"] {
      let desk = try await Desk(
        try Place(),
        [row("d", "folder"), row("e", in: "d", "folder"), row("g", "folder"), row("f0", in: "d"), row("f1", in: "e")]
          + files(9, prefix: "h"))
      for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
      try await desk.throwAway("d")
      let since = try desk.folder.anchor()!.text
      try same(desk.tree(), ["/g"])
      if id == "e" { try desk.putBack(["e": "g/e"], ["f1": "g/e"]) } else { try desk.putBack([:], ["f0": "g"]) }
      let item = try shown(
        try await desk.edit(id, name: id, parent: "g", home: "d", isFolder: id == "e"))
      try same([item.id, item.parentId, item.state.rawValue], [id, "g", "active"])
      try same(desk.tree(), id == "e" ? ["/g", "/g/e", "/g/e/f1"] : ["/g", "/g/f0"])
      let news = try await desk.folder.changes(since: since, words)!
      try same(news.gone, [], id)
      try same(try desk.folder.mirror.isLive(id), true)
      // The rest lies there still, and comes back by itself.
      try same(try await desk.comesBack("d").id, "d")
      try check(desk.tree().contains(id == "e" ? "/d/f0" : "/d/e/f1"), "\(desk.tree())")
    }
  }
  test("what is deleted for good with its folder is not looked for any more") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    let since = try desk.folder.anchor()!.text
    try await desk.throwAway("d")
    for id in ids(0..<2) { desk.space.erase(id) }
    try await desk.hear()
    _ = try await desk.comesBack("d")
    try same(try desk.folder.notGone(), Set(ids(0..<2)))
    try await desk.throwAway("d")
    try same(try await desk.folder.remove("d", named: "d", .erase, base: "folder", fromTrash: true), .removed)
    try same(try desk.folder.notGone(), [])
    let gone = try await desk.folder.changes(since: since, words)!.gone
    try same(Set(gone).intersection(ids(0..<2)), Set(ids(0..<2)), "the system would keep a place for them")

    // The same when Soty had erased the folder too, and it had come back under a new number.
    let other = try await awayDesk(isLost: true)
    try other.putBackAll()
    for id in ids(0..<3) { other.live[id] = nil }
    let new = try await other.comesBack("d").id
    try await other.throwAway(new)
    try check(try other.folder.outbox.sought().contains("f0"))
    try same(try await other.folder.remove(new, named: "d", .erase, base: "folder", fromTrash: true), .removed)
    try same(try other.folder.outbox.sought().filter(["f0", "f1"].contains), [], "it would be looked for a whole day")
  }
  test("a folder the space does not take is not looked through anew each time") { _ in
    let words = Phrases(.en)
    let desk = try await awayDesk(isLost: true)
    let since = try desk.folder.anchor()!.text
    try desk.putBackAll()
    for id in ids(0..<3) { desk.live[id] = nil }
    desk.space.lose = { _, asked in asked.path == "/folders" ? .request : nil }
    let before = desk.sought.filter { $0 == "f0" }.count
    for _ in 0..<40 {
      _ = try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true)
      _ = try await desk.folder.changes(since: since, words)
      desk.clock.sleep(61)
    }
    let looks = desk.sought.filter { $0 == "f0" }.count - before
    try check(looks > 1 && looks < 12, "\(looks) in 40 minutes")
  }
  test("a guest is known by the folder it has come into") { _ in
    // The system has heard neither of the two answers, and the last folder is of somebody else, or theirs.
    for isGuest in [true, false] {
      for how in [Removal.erase, .trash] {
        let what = "\(isGuest) \(how)"
        let desk = try await awayDesk()
        try desk.putBackAll()
        func theirs() { desk.space.make([row("n", "folder", name: "d"), row("x", in: "n")]) }
        if !isGuest { theirs() }
        let first = try await desk.comesBack("d").id
        try same(first == "n", !isGuest, what)
        if !isGuest { desk.space.erase("x") }
        desk.space.erase(first)
        if isGuest { theirs() }
        try await desk.hear()
        let last = try await desk.comesBack("d").id
        try same(last == "n", isGuest, what)
        try await desk.hear()
        for id in ["d"] + ids(0..<3) { desk.live[id] = how == .erase ? nil : try desk.lies(id, id, in: ".Trash") }
        let reply = try await desk.folder.remove("d", named: "d", how, base: "folder", fromTrash: how == .erase)
        if case .back = reply { try same([isGuest, how == .trash], [true, true], what) }
        for _ in 0..<2 {
          try await desk.settle()
          try await desk.hear()
        }
        try same(desk.tree(), isGuest ? ["/d", "/d/x", "/g"] : ["/g"], what)
      }
    }
  }
  test("a folder that was made unheard and erased by somebody is made once more") { _ in
    // One that comes back, and one that is new.
    for isBack in [true, false] {
      let desk = try await awayDesk()
      try desk.putBackAll()
      func asks() async throws -> SpaceFolder.Reply {
        isBack
          ? try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true)
          : try await desk.add("k", nil, as: "t1", .folder)
      }
      desk.space.lose = { _, asked in asked.path == "/folders" ? .answer : nil }
      try same(try await asks(), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      let name = isBack ? "d" : "k"
      let made = desk.space.live("folder").first { $0["name"] as? String == name }!["id"] as! String
      desk.space.erase(made)
      try await desk.hear()
      // The space knows that it has made this one, and has it no more.
      let answer = change([], prev: 0, seq: 0, epoch: epoch).merging(
        ["done": true, "repeat": true, "item": gone(made, seq: 0)]) { $1 }
      desk.space.instead["/folders"] = [.ok(answer)]
      desk.clock.sleep(60)
      _ = try await asks()
      desk.clock.sleep(60)
      let again = try shown(try await asks())
      try check(again.id != made)
      try same(desk.tree(), ["/\(name)", "/g"].sorted())
    }
  }
  test("the last copies in a folder that comes back a second time are known at once") { _ in
    let desk = try await awayDesk(isLost: true)
    try desk.putBackAll()
    let places = desk.live
    for id in ids(0..<3) { desk.live[id] = nil }
    let first = try await desk.comesBack("d").id
    try await desk.throwAway(first)
    desk.space.erase(first)
    try await desk.hear()
    desk.live = places
    _ = try shown(try await desk.edit(first, name: "d", parent: "root", isFromTrash: true, isFolder: true))
    try same(try desk.folder.owed(), Set(ids(0..<3)))
  }
  test("a folder that came back into one of somebody else does not take that one along") { _ in
    let ways: [(Removal, Bool)] = [(.erase, true), (.erase, false), (.trash, false)]
    for ((how, isEmptied), isLate) in ways.flatMap({ [($0, false), ($0, true)] }) {
      let what = "\(how) \(isEmptied) \(isLate)"
      let desk = try await awayDesk()
      try desk.putBackAll()
      if isLate {
        // It was asked for before there was one, and with no connection: only the space finds the other.
        desk.space.lose = { _, asked in asked.path == "/folders" ? .request : nil }
        try same(try await desk.edit("d", parent: "root", isFromTrash: true, isFolder: true), .trouble(.unreachable))
        desk.space.lose = { _, _ in nil }
        desk.clock.sleep(60)
      }
      desk.space.make([row("n", "folder", name: "d"), row("x", in: "n")])
      try same(try await desk.comesBack("d").id, "n", what)
      try await desk.hear()
      // The system has not heard that number, and the person throws away what they take for their own.
      for id in ["d"] + ids(0..<3) { desk.live[id] = isEmptied ? nil : try desk.lies(id, id, in: ".Trash") }
      let reply = try await desk.folder.remove("d", named: "d", how, base: "folder", fromTrash: isEmptied)
      if isEmptied {
        try same(reply, .removed, what)
      } else {
        guard case .back(let row, _) = reply else { throw Broken(description: "\(what): \(reply)") }
        try same(row.id, "n", what)
      }
      for _ in 0..<2 {
        try await desk.settle()
        try await desk.hear()
      }
      try same(desk.tree(), ["/d", "/d/x", "/g"], what)
      // They see it now, and may.
      try await desk.throwAway("n")
      try same(desk.tree(), ["/g"], what)
    }
  }
  test("what was not found for hours in the trash is looked for at once when its folder is back") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try await desk.throwAway("d")
    let since = try desk.folder.anchor()!.text
    for id in ids(0..<2) { desk.space.erase(id) }
    for _ in 0..<12 {
      _ = try await desk.folder.changes(since: since, words)
      desk.clock.sleep(3601)
    }
    _ = try await desk.folder.changes(since: since, words)
    try desk.putBack(["d": "d"], ["f0": "d", "f1": "d"])
    try same(try await desk.comesBack("d").id, "d")
    desk.clock.sleep(11)
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), Set(ids(0..<2)), "the pause of the time in the trash goes on")
  }
  test("what the space refuses while the disk is looked at stays kept") { _ in
    let words = Phrases(.en)
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("e", "folder"), row("f0", in: "d"), row("f1", in: "e")] + files(9, prefix: "h"))
    for id in ids(0..<2) { try desk.folder.outbox.setBase(of: id, to: "v1") }
    desk.live["f0"] = try desk.lies("f0", "f0", in: ".Trash")
    for id in ["d", "e"] { try await desk.throwAway(id) }
    let since = try desk.folder.anchor()!.text
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.outbox.stay(of: "f0")?.stay, .kept)
    // The space has it again, so nobody needs to hold it. The other one is not found, and that takes a while.
    desk.space.change("d", ["state": "active"])
    let outbox = desk.folder.outbox
    desk.seeks = { id in if id == "f1" { try? outbox.fallsBehind("f0") } }
    desk.clock.sleep(3601)
    _ = try await desk.folder.changes(since: since, words)
    try same(try outbox.isBehind("f0"), true, "nobody has looked for the other one")
    try same(try outbox.stay(of: "f0")?.stay, .kept, "the last copy is let go")
  }
  test("a folder that two calls bring back at once is not taken for one of somebody else") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let looks = OSAllocatedUnfairLock(initialState: 0)
    desk.seeks = { id in
      // Each of the two looks twice where the folder is, and whoever makes it does so once more: the first waits for the
      // second each time. A second maker would hear of what the first has just made.
      guard id == "d" else { return }
      let look = looks.withLock { $0 += 1; return $0 }
      if [1, 3, 5].contains(look) {
        for _ in 0..<1000 where looks.withLock({ $0 }) <= look { try? await Task.sleep(nanoseconds: 1_000_000) }
      } else if look == 6 {
        for _ in 0..<2000 where !desk.tree().contains("/d") { try? await Task.sleep(nanoseconds: 1_000_000) }
      }
    }
    try await withThrowingTaskGroup(of: Void.self) { group in
      for id in ["f0", "f1"] { group.addTask { _ = try await desk.comesBack(id) } }
      try await group.waitForAll()
    }
    try same(desk.tree(), ["/d", "/d/f0", "/d/f1", "/g"])
    try check(looks.withLock({ $0 }) <= 5, "two have made it")
    let made = try desk.folder.outbox.created("lost:d") ?? ""
    try same(try desk.folder.outbox.isGuest(made), false, "deleted for good, it would stay in the space")
  }
  test("a file that two calls send anew is made once, also when its name is taken") { _ in
    // Whichever of the two is through first.
    for isOtherFirst in [false, true] {
      let desk = try await Desk(try Place(), files(1) + files(9, prefix: "h"))
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      desk.space.erase("f0")
      desk.space.make([row("n", name: "f0")])
      try await desk.hear()
      let file = try desk.file("new")
      let looks = OSAllocatedUnfairLock(initialState: 0)
      let other = OSAllocatedUnfairLock<Task<SpaceFolder.Reply?, Never>?>(initialState: nil)
      let folder = desk.folder!
      desk.seeks = { id in
        guard id == "root" else { return }
        if looks.withLock({ $0 += 1; return $0 }) == 1 {
          let task = Task.detached { try? await desk.add("f0", file, as: "f0") }
          other.withLock { $0 = task }
          if isOtherFirst { _ = await task.value }
          for _ in 0..<2000 where looks.withLock({ $0 }) < 2 { try? await Task.sleep(nanoseconds: 1_000_000) }
        } else if !isOtherFirst {
          // That one reads its file until the first has its answer.
          for _ in 0..<2000 {
            if let made = try? folder.outbox.created("lost:f0"), !made.isEmpty { return }
            try? await Task.sleep(nanoseconds: 1_000_000)
          }
        }
      }
      var made: SpaceItem?
      await folder.answering { made = try? shown(try await desk.edit("f0", file: file, base: "v1")) }
      guard let reply = await other.withLock({ $0 })?.value else { throw Broken(description: "not asked") }
      try same(desk.tree(), ["/f0", "/f0 2"], "\(isOtherFirst)")
      try same(try shown(reply).id, made?.id, "\(isOtherFirst)")
    }
  }
  test("a file whose first way was cut goes into the folder where it lies now") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    desk.space.lose = { _, asked in asked.path == "/uploads" ? .request : nil }
    try same(try await desk.edit("f0", parent: "d", home: "d"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(60)
    // Meanwhile the person has moved it, and the system offers it as one that it does not know. Nobody has asked for
    // that folder yet.
    _ = try shown(try await desk.add("f0", desk.file("f0"), as: "f0", in: "e"))
    try same(desk.tree(), ["/d", "/d/e", "/d/e/f0", "/g"])
  }
  test("a file refused in a folder that has come back is told about once") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    let new = try await desk.comesBack("d").id
    desk.space.instead["/uploads"] = [.refused(409, "QUOTA", ["need": 5, "free": 0])]
    try same(try await desk.add("x", desk.file("x"), in: new), .trouble(.room))
    try same(try desk.folder.board.state().problems.map(\.name), ["x"])
    // The system offers it as another one, and calls the folder by its old number still.
    try await desk.folder.tidy()
    _ = try shown(try await desk.add("x", desk.file("x"), as: "t2", in: "d"))
    try same(try desk.folder.board.state().problems, [])
  }
  test("what cannot go into its folder goes to the nearest one, also when that has a new number") { _ in
    let desk = try await awayDesk()
    try desk.putBackAll()
    _ = try await desk.comesBack("d")
    // The system is busy and does not say where this one is.
    desk.live["e"] = nil
    _ = try await desk.comesBack("f2")
    try same(desk.tree(), ["/d", "/d/f2", "/g"])
  }
  test("a folder that somebody else has erased does not come back with what is written in it") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder"), row("f0", in: "d")] + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.putBack(["d": "d"], ["f0": "d"])
    for id in ["f0", "d"] { desk.space.erase(id) }
    try await desk.hear()
    _ = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    _ = try shown(try await desk.add("x", desk.file("x"), in: "d"))
    try same(desk.tree(), ["/f0", "/x"])
  }
  test("a folder that was erased with a last copy in it comes back with that") { _ in
    let (desk, _) = try await leftDesk(in: "e", isAtOnce: false)
    try desk.putBack(["e": "d/e"], ["f0": "d/e"])
    let new = try shown(try await desk.edit("f0", home: "e"))
    try same(desk.tree(), ["/d", "/d/e", "/d/e/f0", "/g"])
    try same(try shown(try await desk.edit("e", home: "d", isFolder: true)).id, new.parentId)
  }
  test("a file whose own folder was erased with it goes to the nearest one that is back") { _ in
    for isAtOnce in [false, true] {
      let (desk, news) = try await leftDesk(in: "e", isAtOnce: isAtOnce)
      let words = Phrases(.en)
      try same(news.gone, [], "at once: \(isAtOnce)")
      try same(try desk.folder.owed(), ["f0"])
      try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
      // The system would take the folder away with the file.
      do {
        _ = try await desk.folder.face(of: "e", words)
        try check(false, "the system would hear that there is no such folder")
      } catch SpaceFolder.Trouble.waits {}
      try same(try await desk.edit("e", name: "e 2", home: "d"), .trouble(.waits))
      let new = try shown(try await desk.edit("f0", home: "e"))
      try same([new.parentId, new.contentV], ["d", try desk.place.content("last").id])
      try same(try desk.folder.owed(), [])
      try same(try await desk.folder.face(of: "e", words)?.item.id, nil)
      try same(try await desk.edit("e", name: "e 2", home: "d"), .noSuchItem)
      // Its number is past, and it would lie there empty.
      try same(try desk.folder.board.state().wake, desk.clock.now.timeIntervalSince1970, "the system is to ask")
      let last = try await desk.folder.changes(since: news.next.text, words)
      try same(last?.gone, ["e"])
      try same(try await desk.folder.changes(since: news.next.text, words)?.gone, ["e"], "that answer was lost")
      try same(try await desk.folder.changes(since: last!.next.text, words)?.gone, [], "said once")
    }
  }
  test("a folder that others throw away waits for the last copies in it, and goes then") { _ in
    let (desk, before) = try await leftDesk()
    let words = Phrases(.en)
    desk.space.change("d", ["state": "trashed"])
    let news = try await desk.folder.changes(since: before.next.text, words)
    try same(news?.gone, [], "the system would take the last copy away with it")
    try same(try desk.folder.owed(), ["f0"])
    do {
      _ = try await desk.folder.face(of: "d", words)
      try check(false, "the system would hear that there is no such folder")
    } catch SpaceFolder.Trouble.waits {}
    try same(try await desk.edit("d", name: "d 2"), .trouble(.waits))
    let new = try shown(try await desk.edit("f0", home: "d"))
    try same([new.parentId, new.contentV], ["root", try desk.place.content("last").id])
    try same(try await desk.folder.changes(since: news!.next.text, words)?.gone, ["d"])
    try same(try await desk.edit("d", name: "d 2"), .noSuchItem)
  }
  test("a folder that is back again before the system has asked is not said to be gone") { _ in
    for isBackFirst in [false, true] {
      let (desk, before) = try await leftDesk()
      let words = Phrases(.en)
      desk.space.change("d", ["state": "trashed"])
      let news = try await desk.folder.changes(since: before.next.text, words)
      if isBackFirst { desk.space.change("d", ["state": "active"]) }
      _ = try shown(try await desk.edit("f0", home: "d"))
      if !isBackFirst { desk.space.change("d", ["state": "active"]) }
      let back = try await desk.folder.changes(since: news!.next.text, words)
      try same(back?.gone, [], "\(isBackFirst)")
      try check(back!.changed.contains { $0.item.id == "d" }, "\(isBackFirst)")
    }
  }
  test("a file is left behind also when nothing is left above it but the space itself") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    desk.space.change("d", ["state": "active"])
    try await desk.hear()
    try await desk.hear()
    let since = try desk.folder.anchor()!.text
    desk.live["f0"] = try desk.lies("f0", "last")
    for id in ["f0", "d"] { desk.space.erase(id) }
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try desk.folder.owed(), ["f0"])
    try same(try shown(try await desk.edit("f0", home: "d")).parentId, "root")
  }
  test("a list with a hole in it does not say that the space has a file again") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.erase("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    // The answer brings the folder, and the network goes before what was erased in between has come.
    desk.space.instead["/changes"] = Array(repeating: .refused(503, "BUSY", [:]), count: 9)
    _ = try await desk.edit("d", parent: "root", isFromTrash: true)
    try check(try desk.folder.mirror.isLive("f0"), "so it seems")
    _ = try await desk.folder.changes(since: since, words)
    _ = try await desk.folder.settle()
    try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
    desk.space.instead = [:]
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try desk.folder.owed(), ["f0"])
  }
  test("what was taken out of the trash is not forgotten when that is emptied") { _ in
    for isErased in [false, true] {
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("g", "folder")] + files(3, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      for id in ids(0..<3) {
        try desk.folder.outbox.setBase(of: id, to: "v1")
        desk.live[id] = try desk.lies(id, "last", in: ".Trash")
      }
      try await desk.throwAway("d")
      for id in ids(0..<3) + (isErased ? ["d"] : []) { desk.space.erase(id) }
      let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
      desk.space.lose = cut
      desk.live["f0"] = try desk.lies("f0", "last")
      try same(try await desk.edit("f0", parent: "g", home: "g"), .trouble(.unreachable))
      // One of the others is found there still, and one is not.
      desk.live["f2"] = nil
      try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed)
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.owed(), ["f0"], "\(isErased)")
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      let new = try shown(try await desk.edit("f0", parent: "g", home: "g"))
      try same([new.parentId, new.contentV], ["g", try desk.place.content("last").id])
      try same(try desk.folder.owed(), [])
    }
  }
  test("what was taken out of the trash is kept until the space has it in another folder") { _ in
    // The system tells of the move before the trash is emptied or after it, and only then does Soty erase the file.
    for isToldFirst in [false, true] {
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
      try await desk.throwAway("d")
      let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
      desk.space.lose = cut
      let there = try desk.lies("f0", "last")
      if isToldFirst { try same(try await desk.edit("f0", parent: "g", home: "g"), .trouble(.unreachable)) }
      // The system may be too busy to say where a file lies, but of this one it has said so itself.
      desk.live["f0"] = isToldFirst ? nil : there
      try same(try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true), .removed)
      desk.live["f0"] = there
      _ = try await desk.folder.changes(since: since, words)
      try same(try desk.folder.outbox.stay(of: "f0")?.stay, .kept, "\(isToldFirst)")
      if !isToldFirst { try same(try await desk.edit("f0", parent: "g", home: "g"), .trouble(.unreachable)) }
      try same(try desk.folder.owed(), [], "the system is about to hand it over anyway")
      // Somebody throws that folder away as well, and later the trash of Soty is emptied.
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      desk.space.change("g", ["state": "trashed"])
      let held = try await desk.folder.changes(since: since, words)!
      try same(held.gone, [], "the system would take the last copy away with it")
      for id in ["d", "f0"] { desk.space.erase(id) }
      let news = try await desk.folder.changes(since: held.next.text, words)
      try same(news?.gone, ["d"], "\(isToldFirst)")
      try same(try desk.folder.owed(), ["f0"])
      let new = try shown(try await desk.edit("f0", parent: "g", home: "g"))
      try same([new.parentId, new.contentV], ["root", try desk.place.content("last").id])
      try same(try await desk.folder.changes(since: news!.next.text, words)?.gone, ["g"])
    }
  }
  test("what the space has in another folder is no last copy any more") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("f0")
    try same(try desk.folder.outbox.stay(of: "f0")?.stay, .kept)
    let back = try shown(try await desk.edit("f0", parent: "g", home: "g"))
    try same([back.id, back.parentId], ["f0", "g"])
    try same(try desk.folder.outbox.stay(of: "f0")?.stay, .over, "before the system asks for the news")
    try same(try desk.folder.outbox.taken("f0"), nil)
  }
  test("a folder that waited for a last copy is named also when that goes with the trash") { _ in
    let (desk, since) = try await deepDesk()
    let words = Phrases(.en)
    // Now the person throws the inner folder away again, and empties the trash.
    desk.live["f0"] = nil
    _ = try await desk.folder.remove("d", named: "d", .trash, base: "folder")
    _ = try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true)
    try same(try desk.folder.owed(), [])
    try same(try await desk.folder.changes(since: since, words)?.gone, ["e"])
  }
  test("the folders a last copy was taken out of do not wait for it") { _ in
    let (desk, since) = try await deepDesk()
    desk.space.lose = cut
    try same(try await desk.edit("f0", parent: "g", home: "g"), .trouble(.unreachable))
    try same(try await desk.folder.changes(since: since, Phrases(.en))?.gone, ["d", "e"])
  }
  test("nor does it wait when the last copy was moved out of the trash before") { _ in
    let (desk, since) = try await deepDesk()
    let words = Phrases(.en)
    _ = try await desk.folder.remove("d", named: "d", .trash, base: "folder")
    desk.space.lose = cut
    try same(try await desk.edit("f0", parent: "g", home: "g"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    _ = try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true)
    try same(try desk.folder.owed(), ["f0"])
    try same(try await desk.folder.changes(since: since, words)?.gone, ["e"])
  }
  test("nor does a change that nobody asks the space about say so while the list has a hole") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.erase("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.instead["/changes"] = Array(repeating: .refused(503, "BUSY", [:]), count: 9)
    _ = try await desk.edit("d", parent: "root", isFromTrash: true)
    try check(try desk.folder.mirror.isLive("f0"), "so it seems")
    _ = try await desk.edit("f0", home: "d")
    try same(try desk.folder.outbox.stay(of: "f0")?.stay, .kept)
    desk.space.instead = [:]
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try desk.folder.owed(), ["f0"])
  }
  test("the folder is held that a last copy was moved to, by itself or in its own folder") { _ in
    for moved in ["f0", "d"] {
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
      try await desk.throwAway(moved)
      let before = try desk.folder.anchor()!.text
      for id in moved == "d" ? ["f0", "d"] : ["f0"] { desk.space.erase(id) }
      let since = try await desk.folder.changes(since: before, words)!.next.text
      desk.live["f0"] = try desk.lies("f0", "last")
      desk.space.lose = cut
      _ = try await desk.edit(moved, parent: "g", home: "g", isFromTrash: true)
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      desk.space.change("g", ["state": "trashed"])
      try same(try await desk.folder.changes(since: since, words)?.gone, [], moved)
      try same(try desk.folder.owed(), ["f0"], moved)
      // Thrown away once more, it lies in the trash again and holds nothing.
      let last = try desk.folder.anchor()!.text
      _ = try await desk.folder.remove(moved, named: moved, .trash, base: nil)
      try same(try desk.folder.owed(), [], moved)
      try same(try await desk.folder.changes(since: last, words)?.gone, ["g"], moved)
    }
  }
  test("what is opened in a folder on its way out of the trash is a last copy as well") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.lose = cut
    _ = try await desk.edit("d", parent: "g", home: "g", isFromTrash: true)
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try desk.folder.outbox.setBase(of: "f1", to: "v1")
    try desk.folder.keepLastCopy(broughtNow: try desk.folder.mirror.item("f1")!)
    desk.live["f1"] = try desk.lies("f1", "opened")
    try same(try desk.folder.outbox.kept(in: "d"), ["f0", "f1"], "before anybody has to look for it")
    for id in ["f0", "f1", "d"] { desk.space.erase(id) }
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
    try same(try desk.folder.owed(), ["f0", "f1"])
  }
  test("where a folder was taken is forgotten when the space has it, also after a hole in the list") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.change("h0", ["name": "other"])
    desk.space.instead["/changes"] = Array(repeating: .refused(503, "BUSY", [:]), count: 9)
    _ = try await desk.edit("d", parent: "root", isFromTrash: true)
    desk.space.instead = [:]
    desk.space.change("d", ["parentId": "g"])
    let next = try await desk.folder.changes(since: since, words)!.next.text
    try same(try desk.folder.outbox.taken("d"), nil)
    try await desk.hear()
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("g")
    for id in ["f0", "d", "g"] { desk.space.erase(id) }
    try same(try await desk.folder.changes(since: next, words)?.gone, [])
    try same(try desk.folder.owed(), [], "it lies in the trash")
  }
  test("the folder is held too that a living one was moved to with a last copy in it") { _ in
    let (desk, news) = try await leftDesk()
    let words = Phrases(.en)
    desk.space.lose = cut
    try same(try await desk.edit("d", parent: "g", home: "g"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try same(try desk.folder.outbox.taken("d"), "g")
    desk.space.change("g", ["state": "trashed"])
    let held = try await desk.folder.changes(since: news.next.text, words)!
    try same(held.gone, [])
    // The space lays the file where its folder is, and nothing waits for it any more.
    try same(try shown(try await desk.edit("f0", home: "d")).parentId, "d")
    try same(try await desk.folder.changes(since: held.next.text, words)?.gone.contains("g"), true)
  }
  test("what the space has refused stays when somebody else throws it away, by itself or with its folder") { _ in
    for thrown in ["f0", "d"] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
      desk.space.change(thrown, ["state": "trashed"])
      let news = try await desk.folder.changes(since: since, words)!
      try same(news.gone, [], thrown)
      let next = news.next.text
      try same(try desk.folder.owed(), ["f0"], thrown)
      let new = try shown(try await desk.edit("f0", file: desk.live["f0"], home: "root"))
      try check(new.id != "f0", "it goes to the space as a new file")
      try same(new.name, "f0")
      try same(try shown(try await desk.edit("f0", file: desk.live["f0"], home: "root")).id, new.id)
      try same(try desk.folder.owed(), [], thrown)
      try same(try desk.folder.outbox.behind(), [], thrown)
      let wake = try desk.folder.board.state().wake
      try same(wake, thrown == "d" ? desk.clock.now.timeIntervalSince1970 : nil, "the folder is to be named")
      try same(try await desk.folder.changes(since: next, words)?.gone, thrown == "d" ? ["d"] : [], "it has a new number")
    }
  }
  test("what is written into a file that came back does not go into the one made in its place") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    var since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    since = try await desk.folder.changes(since: since, words)!.next.text
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], home: "d"))
    desk.space.change("f0", ["state": "active"])
    since = try await desk.folder.changes(since: since, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    since = try await desk.folder.changes(since: since, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "second")
    let third = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    try check(third.id != new.id && third.id != "f0", "each content is a file of its own")
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.mirror.item(new.id)?.contentV, try desk.place.content("last").id)
    try same(try desk.folder.mirror.item(third.id)?.contentV, try desk.place.content("second").id)
  }
  test("what is written into a file that is back does not go into the new one, also before the system has heard of that") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    _ = try await desk.folder.changes(since: since, words)
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], home: "d"))
    try check(new.id != "f0", "it is a new file")
    desk.space.change("f0", ["state": "active"])
    try await desk.hear()
    desk.live["f0"] = try desk.lies("f0", "second")
    let now = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    try same(now.id, "f0")
    // Nobody knows any more what it was made from, so it lies beside what the space has.
    try await desk.hear()
    let (last, second) = (try desk.place.content("last").id, try desk.place.content("second").id)
    let all = try desk.folder.mirror.news(after: 0, limit: 100).compactMap { row, _ -> SpaceItem? in
      if case .item(let item) = row, [last, second].contains(item.contentV) { return item } else { return nil }
    }
    try same(all.filter { $0.contentV == last }.map(\.id), [new.id])
    try same(all.filter { $0.contentV == second }.count, 1)
  }
  test("what the space has refused waits for its folder on the way out of the trash") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.lose = cut
    _ = try await desk.edit("d", parent: "root", isFromTrash: true)
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try same(try desk.folder.owed(), [], "its folder comes first")
    let file = desk.live["f0"]
    try same(try await desk.edit("f0", file: file, base: "v1", home: "d"), .trouble(.waits))
    _ = try shown(try await desk.edit("d", parent: "root", isFromTrash: true))
    try same(try desk.folder.owed(), ["f0"])
    let now = try shown(try await desk.edit("f0", file: file, base: "v1", home: "d"))
    try same([now.id, now.contentV], ["f0", try desk.place.content("last").id])
  }
  test("the answer about a file thrown away meanwhile is lost, and there is one new file") { _ in
    // Somebody else may have a file of that name there since.
    for isTaken in [false, true] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
      desk.space.change("f0", ["state": "trashed"])
      if isTaken { desk.space.make([row("n", in: "d", name: "f0")]) }
      desk.space.lose = cutAtTheEnd()
      try same(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      let next = try await desk.folder.changes(since: since, words)!.next.text
      let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
      let last = try desk.place.content("last").id
      try same(try desk.folder.outbox.base(of: new.id), last)
      try same(try desk.folder.outbox.behind(), [])
      try same(try desk.folder.outbox.stay(of: "f0")?.stay.isKept, false)
      try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, new.id)
      _ = try await desk.folder.changes(since: next, words)
      try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, new.id)
      let all = try desk.folder.mirror.news(after: 0, limit: 100).compactMap { row, _ -> String? in
        if case .item(let item) = row, item.contentV == last { return item.id } else { return nil }
      }
      try same(all, [new.id])
      try same(try desk.folder.owed(), [])
    }
  }
  test("a folder is let go when the last copy in it lies beside as a file of its own") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    desk.space.lose = cutAtTheEnd()
    try same(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    desk.space.change("d", ["state": "trashed"])
    let news = try await desk.folder.changes(since: since, words)!
    try same(news.gone.contains("d"), false, "the last copy lies in it")
    try same(try desk.folder.board.state().wake, nil)
    let new = try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d"))
    try check(new.id != "f0", "it is a file of its own")
    try same(try desk.folder.board.state().wake, desk.clock.now.timeIntervalSince1970, "the folder is to be named")
    try same(try await desk.folder.changes(since: news.next.text, words)?.gone.contains("d"), true)
  }
  test("what is written into a file on its way to the trash does not bring it out of there") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(2, in: "d") + files(9, prefix: "h"))
    for id in ["f0", "f1"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    try desk.folder.outbox.fallsBehind("f1")
    desk.live["f1"] = try desk.lies("f1", "refused")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("f0")
    // Its folder is on its way elsewhere, and it does not go along.
    desk.space.lose = cut
    _ = try await desk.edit("d", parent: "g", home: "g")
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try same(try desk.folder.outbox.taken("d"), "g")
    // Somebody else has written into it meanwhile, and what is here lies beside that.
    desk.space.change("f0", ["contentV": "v2"])
    try same(try shown(try await desk.edit("f0", file: desk.live["f0"], base: "v1", home: "d")).id, "f0")
  }
  test("what was taken out of the trash is there for the space when it lives there") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("f0")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.lose = cut
    _ = try await desk.edit("f0", parent: "d", home: "d", isFromTrash: true)
    desk.space.lose = { _, _ in nil }
    // The space said yes, and somebody has thrown it away before the list showed it.
    try desk.folder.outbox.land(taken: "f0")
    desk.space.change("f0", ["name": "b.mp4"])
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.outbox.taken("f0"), "d")
  }
  test("a file is where the space has moved it, although its content is refused each time") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
    desk.space.room = 0
    for time in ["first", "again"] {
      let reply = try await desk.edit("f0", parent: "g", file: desk.live["f0"], base: "v1", home: "g")
      try same(reply, .trouble(.room), time)
      try same(try desk.folder.outbox.landed(), ["f0"], time)
    }
  }
  test("a file somebody else has moved meanwhile holds the folder it lies in here, when its content is refused") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder"), row("k", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))!.next.text
    desk.space.room = 0
    desk.space.change("f0", ["parentId": "k", "metaV": 2])
    let reply = try await desk.edit("f0", parent: "g", file: desk.live["f0"], base: "v1", home: "g")
    try same(reply, .trouble(.room))
    try same(desk.space.rows["f0"]?["parentId"] as? String, "k", "theirs stays")
    desk.space.change("g", ["state": "trashed"])
    try same(try await desk.folder.changes(since: since, Phrases(.en))?.gone, [])
  }
  test("a new name does not say that a file is in the folder it was moved to") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    _ = try await desk.folder.changes(since: try desk.folder.anchor()!.text, Phrases(.en))
    desk.space.lose = cut
    _ = try await desk.edit("f0", parent: "g", home: "g")
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    // The disk with its content is away for the moment.
    desk.live["f0"] = nil
    _ = try shown(try await desk.edit("f0", name: "b.mp4", home: "g"))
    try same(try desk.folder.outbox.taken("f0"), "g")
  }
  test("a file thrown away by somebody else is named when there is nothing left to send") { _ in
    let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    var since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    let news = try await desk.folder.changes(since: since, words)!
    try same(news.gone, [])
    since = news.next.text
    try desk.folder.outbox.catchesUp("f0")
    try same(try await desk.folder.changes(since: since, words)?.gone, ["f0"])
  }
  test("a folder the space refused to move holds the one it lies in now") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    var since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("g", ["state": "trashed"])
    try same(try await desk.edit("d", parent: "g", home: "g"), .trouble(.refused("PARENT_GONE")))
    for _ in 0..<2 {
      let news = try await desk.folder.changes(since: since, words)!
      try same(news.gone, [])
      since = news.next.text
    }
    _ = try shown(try await desk.edit("d", parent: "root"))
    try same(try desk.folder.outbox.taken("d"), nil, "it is where the space has it")
    try same(try await desk.folder.changes(since: since, words)?.gone, ["g"])
  }
  test("a folder is held that another was moved to last, whatever the space has said of the one before") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder"), row("k", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    // The space says yes, and with a hole in the list nobody sees it.
    desk.space.change("h0", ["name": "other"])
    desk.space.instead["/changes"] = Array(repeating: .refused(503, "BUSY", [:]), count: 9)
    _ = try await desk.edit("d", parent: "g", home: "g")
    desk.space.instead = [:]
    desk.space.lose = cut
    _ = try await desk.edit("d", parent: "k", home: "k")
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try same(try desk.folder.outbox.taken("d"), "k")
    desk.space.change("k", ["state": "trashed"])
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
  }
  test("a folder is held too while the space has the one in it only where it lay before") { _ in
    let desk = try await Desk(
      try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "last")
    // It comes out of the trash of Soty, and what is to move it gets lost.
    desk.space.lose = { _, asked in asked.path.hasSuffix("/items/update") ? .request : nil }
    _ = try await desk.edit("d", parent: "g", home: "g", isFromTrash: true)
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    try same(desk.space.state("d"), "active")
    desk.space.change("g", ["state": "trashed"])
    try same(try await desk.folder.changes(since: since, words)?.gone, [])
  }
  test("what the space has refused is held in the folder it was moved to, by itself or with its own folder") { _ in
    for moved in ["f0", "d"] {
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last")
      let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
      desk.space.lose = cut
      try same(try await desk.edit(moved, parent: "g", home: "g"), .trouble(.unreachable), moved)
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      desk.space.change("g", ["state": "trashed"])
      let news = try await desk.folder.changes(since: since, words)!
      try same(news.gone, [], moved)
      desk.space.change("g", ["state": "active"])
      _ = try await desk.folder.changes(since: news.next.text, words)
      let now = try shown(try await desk.edit(moved, parent: "g", home: "g"))
      try same([now.id, now.parentId], [moved, "g"])
      try same(try desk.folder.outbox.taken(moved), nil)
    }
  }
  test("what the system is about to hand over with its content is not asked for") { _ in
    let desk = try await Desk(try Place(), [row("g", "folder")] + files(1) + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try desk.folder.outbox.fallsBehind("f0")
    desk.live["f0"] = try desk.lies("f0", "last")
    let since = try await desk.folder.changes(since: try desk.folder.anchor()!.text, words)!.next.text
    desk.space.change("f0", ["state": "trashed"])
    _ = try await desk.folder.changes(since: since, words)
    try same(try desk.folder.owed(), ["f0"])
    desk.space.lose = cut
    let file = desk.live["f0"]
    try same(try await desk.edit("f0", parent: "g", file: file, base: "v1", home: "g"), .trouble(.unreachable))
    try same(try desk.folder.owed(), [])
    desk.space.lose = { _, _ in nil }
    desk.clock.now.addTimeInterval(60)
    let now = try shown(try await desk.edit("f0", parent: "g", file: file, base: "v1", home: "g"))
    try same([now.id, now.parentId, now.contentV], ["f0", "g", try desk.place.content("last").id])
    try same(try desk.folder.outbox.behind(), [])
  }
  test("a last copy goes with the folder it was laid into, wherever that is moved") { _ in
    let desk = try await Desk(
      try Place(), [row("g", "folder"), row("k", "folder")] + files(1) + files(9, prefix: "h"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("f0")
    let before = try desk.folder.anchor()!.text
    desk.space.erase("f0")
    var since = try await desk.folder.changes(since: before, words)!.next.text
    desk.live["f0"] = try desk.lies("f0", "last")
    desk.space.lose = cut
    _ = try await desk.edit("f0", parent: "g", home: "g", isFromTrash: true)
    for (folder, next) in [("g", "k"), ("k", nil)] {
      desk.space.lose = { _, _ in nil }
      desk.clock.now.addTimeInterval(60)
      desk.space.change(folder, ["state": "trashed"])
      let news = try await desk.folder.changes(since: since, words)!
      try same(news.gone, [], folder)
      since = news.next.text
      desk.space.lose = cut
      if let next { _ = try await desk.edit(folder, parent: next, home: next) }
    }
    try same(try desk.folder.owed(), ["f0"])
  }
  test("what the space has refused and then erased is not gone when its folder is back") { _ in
    for isBack in [true, false] {
      let desk = try await Desk(
        try Place(), [row("d", "folder"), row("g", "folder")] + files(1, in: "d") + files(9, prefix: "h"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      try desk.folder.outbox.fallsBehind("f0")
      desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
      try await desk.throwAway("d")
      let before = try desk.folder.anchor()!.text
      desk.space.erase("f0")
      let since = try await desk.folder.changes(since: before, words)!.next.text
      if isBack {
        desk.live["f0"] = try desk.lies("f0", "last")
        desk.space.change("d", ["state": "active"])
        try same(try await desk.folder.changes(since: since, words)?.gone, [])
        try same(try desk.folder.owed(), ["f0"])
        try same(try shown(try await desk.edit("f0", home: "d")).parentId, "d")
      } else {
        _ = try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true)
      }
      try same(try desk.folder.owed(), [], "\(isBack)")
      try same(try desk.folder.outbox.isBehind("f0"), false, "\(isBack)")
    }
  }
  test("nobody brings the content of what was left behind, and it is not said to be gone") { place in
    let (desk, _) = try await leftDesk()
    let temporary = place.file("temporary")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    do {
      _ = try await desk.folder.content(of: "f0", into: temporary, loader: Storage([]), site: nil)
      try check(false, "there is no such content")
    } catch SpaceFolder.Trouble.waits {}
  }
  test("what Soty erased and what it brought back may come with one list") { _ in
    let (desk, news) = try await leftDesk(isAtOnce: true)
    try same(news.gone, [], "the system would take the last copy away")
    try same(try desk.folder.owed(), ["f0"])
    try same(try shown(try await desk.edit("f0", home: "d")).contentV, try desk.place.content("last").id)
  }
  test("nothing is left behind of a folder that went from the trash of this Mac") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", in: "d", "folder")] + files(1, in: "e"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("e")
    for id in ["e", "f0"] { desk.space.erase(id) }
    try await desk.hear()
    try await desk.folder.keepLastCopies()
    try check(try desk.folder.outbox.stay(of: "f0")?.stay.isKept == true)
    try same(try desk.folder.owed(), [], "it lies in the trash still")
    try await desk.remove(["e"], .erase)
    try check(try desk.folder.outbox.stay(of: "f0")?.stay.isKept == false, "it would be looked for for ever")
    try same(try desk.folder.owed(), [])
  }
  test("nor of one that Soty erases after the trash of this Mac was emptied") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    let since = try desk.folder.anchor()!.text
    try check(try desk.folder.outbox.stay(of: "f0")?.stay.isKept == true)
    _ = try await desk.folder.remove("d", named: "d", .erase, base: nil, fromTrash: true)
    for id in ["d", "f0"] { desk.space.erase(id) }
    try same(try await desk.folder.changes(since: since, words)?.gone.sorted(), ["d", "f0"])
    try same(try desk.folder.owed(), [])
  }
  test("what goes to the trash here just after others threw it away is known there") { place in
    let desk = try await Desk(place, files(9))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    let since = try desk.folder.anchor()!.text
    desk.space.change("f0", ["state": "trashed"])
    let news = try await desk.folder.changes(since: since, words)
    try same(news?.gone, ["f0"])
    try await desk.remove(["f0"])
    _ = try await desk.folder.changes(since: news!.next.text, words)
    try same(try desk.folder.outbox.base(of: "f0"), "v1", "a change of it would lie beside it")
  }
  test("taken out of its folder in the trash and laid beside it, a file stays there") { _ in
    for isErased in [false, true] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
      try await desk.throwAway("d")
      if isErased {
        for id in ["d", "f0"] { desk.space.erase(id) }
        try await desk.hear()
      }
      let thrown = try shown(
        try await desk.folder.bin(.init(id: "f0", base: "v1", savedAt: start, home: (parent: "", name: "f0 2"), isFromTrash: true)))
      try same(thrown.state, .trashed, "it would go back into the folder")
      try same(try desk.folder.outbox.nameInBin("f0"), "f0 2")
      try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
      // The folder is deleted from the trash, and the file is not in it.
      try await desk.remove(["d"], .erase)
      try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
    }
  }
  test("so does a folder with all that is in it, and a file that nobody can find") { place in
    let desk = try await Desk(
      place, [row("d", "folder"), row("e", in: "d", "folder")] + files(1, in: "e") + files(1, in: "d", prefix: "g"))
    let words = Phrases(.en)
    for id in ["f0", "g0"] { try desk.folder.outbox.setBase(of: id, to: "v1") }
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    for id in ["d", "e", "f0", "g0"] { desk.space.erase(id) }
    try await desk.hear()
    let folder = try shown(
      try await desk.folder.bin(.init(id: "e", base: "folder", savedAt: start, home: (parent: "", name: "e 2"))))
    try same(folder.kind, .folder)
    let file = try shown(
      try await desk.folder.bin(.init(id: "g0", base: "v1", savedAt: start, home: (parent: "", name: "g0 2"))))
    try same(file.contentV, "v1")
    try same(file.name, "g0 2")
    try await desk.remove(["d"], .erase)
    try await desk.folder.keepLastCopies()
    for id in ["f0", "g0"] { try same(try await desk.folder.face(of: id, words)?.hold, .stays, id) }
  }
  test("what was written before somebody else threw its folder away stays in the trash of this Mac") { _ in
    for isErased in [false, true] {
      let desk = try await Desk(try Place(), [row("d", "folder")] + files(1, in: "d"))
      let words = Phrases(.en)
      try desk.folder.outbox.setBase(of: "f0", to: "v1")
      desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
      if isErased { for id in ["f0", "d"] { desk.space.erase(id) } } else { desk.space.change("d", ["state": "trashed"]) }
      try await desk.hear()
      let edit = SpaceFolder.Edit(id: "f0", file: try desk.file("last"), base: "v1", savedAt: start, home: (parent: "", name: "f0"))
      try same(try shown(try await desk.folder.bin(edit)).state, .trashed)
      try check(try desk.folder.outbox.isBehind("f0"), "the space has never had it")
      try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
      if !isErased { continue }
      desk.live["f0"] = try desk.lies("f0", "last")
      _ = try shown(try await desk.edit("f0", parent: "root", isFromTrash: true))
      try same(try desk.folder.outbox.behind(), [], "it has gone under a new number")
    }
  }
  test("a file whose time has not come says nothing about the connection") { place in
    let desk = try await Desk(place, files(1))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.space.lose = cut
    let file = try desk.file("mine")
    try same(try await desk.edit("f0", file: file, base: "v1"), .trouble(.unreachable))
    desk.space.lose = { _, _ in nil }
    _ = try await desk.folder.refresh()
    try desk.folder.board.change { $0.easeAt = nil }
    let next = desk.clock.now.addingTimeInterval(60).timeIntervalSince1970
    try desk.folder.outbox.database.run("update intents set next_at = ?", next)
    let asked = desk.space.asked.count
    try same(try await desk.edit("f0", file: file, base: "v1"), .trouble(.rests))
    try same(desk.space.asked.count, asked)
    try same(try desk.folder.board.state().connection, .good)
    try same(try desk.folder.board.state().easeAt, next, "then the system may ask again")
    desk.clock.now.addTimeInterval(61)
    _ = try shown(try await desk.edit("f0", file: file, base: "v1"))
  }
  test("a file that came back as a new one leaves nothing under its old number") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d"))
    let words = Phrases(.en)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.throwAway("d")
    for id in ["d", "f0"] { desk.space.erase(id) }
    try await desk.hear()
    try same(try await desk.folder.list(.workingSet, after: "", words).faces.map(\.item.id), ["f0"])
    desk.live["f0"] = try desk.lies("f0", "last")
    let back = try shown(try await desk.edit("f0", parent: "root", isFromTrash: true))
    try same(try await desk.folder.list(.workingSet, after: "", words).faces.map(\.item.id), [back.id])
  }
  test("what was decided is told of although nobody could look for the last copies") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(1, in: "d"))
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    try await desk.throwAway("d")
    try await desk.open()
    _ = try await desk.folder.settle()
    try check(desk.folder.nextLook != nil)
    try await desk.open()
    try await desk.folder.keepLastCopies()
    desk.clock.now.addTimeInterval(SpaceFolder.absent + 1)
    try desk.folder.outbox.database.run("drop table roads")
    let settled = try await desk.folder.settle()
    try check(settled.isNews)
    try same(settled.again, desk.clock.now.addingTimeInterval(60), "not at once, for its time is over")
  }
  test("the system reads what is to stay in its own numbers") { _ in
    try same(NSFileProviderContentPolicy(rawValue: Face.Hold.asFolder.rawValue), .inherited)
    try same(NSFileProviderContentPolicy(rawValue: Face.Hold.mayGo.rawValue), .downloadLazily)
    try same(NSFileProviderContentPolicy(rawValue: Face.Hold.stays.rawValue), .downloadEagerlyAndKeepDownloaded)
  }
  test("in a folder that was thrown away only what lies on this disk is kept, also by an older Soty") { _ in
    for isErased in [false, true] {
      let rows = [row("d", "folder"), row("e", in: "d", "folder")] + files(3, in: "e") + files(20, prefix: "g")
      let desk = try await Desk(try Place(), rows)
      let words = Phrases(.en)
      for id in ["f0", "f1"] {
        try desk.folder.outbox.setBase(of: id, to: "v1")
        desk.live[id] = try desk.lies(id, "last", in: ".Trash")
      }
      desk.distant.insert("f1")
      let before = try desk.folder.anchor()!.text
      let told = try await desk.folder.face(of: "f0", words)?.version
      try await desk.throwAway("d")
      let all = ["d", "e", "f0", "f1", "f2"]
      func holds(_ faces: [Face]?) -> [String] { (faces ?? []).filter { $0.hold == .stays }.map(\.item.id).sorted() }
      try same(holds(try await desk.folder.changes(since: before, words)?.changed), ["f0"], "the others would be loaded")
      if isErased {
        for id in all { desk.space.erase(id) }
        try await desk.hear()
      }
      // An older Soty wrote none of this down.
      try desk.folder.outbox.database.run("delete from stays")
      try await desk.open()
      let news = try await desk.folder.changes(since: before, words)
      try same(holds(news?.changed), ["f0"])
      let kept = news?.changed.first { $0.item.id == "f0" }
      try same(kept?.item.parentId, "e")
      try same(kept?.filename, "f0")
      try check(kept?.version != told, "\(isErased): the system would not look at it")
      try same(kept?.contentVersion, isErased ? "v1" : try desk.folder.mirror.item("f0")?.contentV)
      try same(news?.gone.contains("f0"), false)
      try same(try await desk.folder.face(of: "f0", words)?.hold, .stays)
      try same(try await desk.folder.changes(since: news!.next.text, words)?.changed.count, 0, "said once")
    }
  }
  test("a file is let go only in the version the space has") { place in
    let desk = try await Desk(place, files(1))
    try check(try !desk.folder.mayLetGo("f0"), "nobody knows what lies here")
    let version = try desk.folder.mirror.item("f0")?.contentV
    try desk.folder.outbox.setBase(of: "f0", to: "older")
    try check(try !desk.folder.mayLetGo("f0"))
    try desk.folder.outbox.setBase(of: "f0", to: version)
    try check(try desk.folder.mayLetGo("f0"))
    try desk.folder.outbox.fallsBehind("f0")
    try await desk.folder.keepLastCopies()
    try same(try await desk.folder.face(of: "f0", Phrases(.en))?.hold, .stays, "what the space refused is here only")
    // Nobody knows which version it was written from.
    try desk.folder.outbox.database.run("delete from bases")
    try same(try await desk.folder.list(.workingSet, after: "", Phrases(.en)).faces.map(\.item.id), ["f0"])
    try desk.folder.outbox.catchesUp("f0")
    try await desk.folder.keepLastCopies()
    try same(try await desk.folder.face(of: "f0", Phrases(.en))?.hold, .asFolder)
  }
  test("a file that was brought back in Soty still owes what the space refused") { place in
    let desk = try await Desk(place, files(200))
    let last = try desk.lies("f0", "last")
    desk.space.room = 0
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    let edit = SpaceFolder.Edit(
      id: "f0", file: last, base: "v1", savedAt: start, home: (parent: "root", name: "f0"))
    desk.live["f0"] = desk.place.file(".Trash/f0")
    try same(try await desk.folder.bin(edit), .trouble(.waits))
    try await desk.settle()
    _ = try shown(try await desk.folder.bin(edit))
    try same(try desk.folder.owed(), [])
    desk.space.change("f0", ["state": "active"])
    try await desk.hear()
    try same(try desk.folder.owed(), ["f0"])
    try same(try desk.folder.outbox.touched(), ["f0"], "it is saved when the folder goes")
  }
  test("a new file that was refused is asked for anew when its folder is put back") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(200))
    let file = try desk.lies("a.mp4", "one")
    desk.live["d"] = file.deletingLastPathComponent()
    desk.space.room = 0
    try same(try await desk.add("a.mp4", file, in: "d"), .trouble(.room))
    desk.live["d"] = desk.place.file(".Trash/d")
    try await desk.folder.forgetGone()
    try same(try desk.folder.board.state().problems, [])
    desk.live["d"] = file.deletingLastPathComponent()
    let asked = desk.space.count("/uploads")
    try same(try await desk.add("a.mp4", file, in: "d"), .trouble(.room), "and not that nobody knows what is wrong")
    try same(desk.space.count("/uploads"), asked + 1)
    try same(try desk.folder.board.state().problems.map(\.code), ["QUOTA"])
    try same(try await desk.add("a.mp4", file, in: "d"), .trouble(.room))
    try same(desk.space.count("/uploads"), asked + 1, "it is not asked again so soon")
  }
  test("a file that comes back by itself still owes what the space refused") { place in
    let desk = try await Desk(place, files(9))
    let last = try desk.lies("f0", "last")
    desk.live["f0"] = last
    (desk.space.room, desk.space.mayDelete) = (0, false)
    try desk.folder.outbox.setBase(of: "f0", to: "v1")
    let edit = SpaceFolder.Edit(
      id: "f0", file: try desk.file("last"), base: "v1", savedAt: start, home: (parent: "root", name: "f0"))
    desk.live["f0"] = desk.place.file(".Trash/f0")
    try same(try await desk.folder.bin(edit), .trouble(.waits))
    try await desk.settle()
    let reply = try await desk.folder.bin(edit)
    guard case .back = reply else { throw Broken(description: "\(reply)") }
    try check(try desk.folder.owesContent(reply), "the system would take it for sent")
    try same(try desk.folder.board.state().problems.map(\.code), ["QUOTA"])
    try check(try !desk.folder.mayLetGo("f0"))
    desk.live["f0"] = last
    desk.space.room = nil
    try await desk.folder.tidy()
    let sent = try await desk.edit("f0", file: last, base: "v1")
    try same(try shown(sent).contentV, try place.content("last").id)
    try same(try desk.folder.owesContent(sent), false)
    try same(try desk.folder.board.state().problems, [])
  }
  test("what is erased for good is owed to nobody") { place in
    let desk = try await Desk(place, files(200))
    for id in ["f0", "f1"] { try desk.folder.outbox.fallsBehind(id) }
    try await desk.remove(["f0"], .erase)
    // The trash of this Mac is emptied.
    _ = try await desk.folder.remove("f1", named: "f1", .erase, base: nil, fromTrash: true)
    try same(try desk.folder.outbox.behind(), [])
  }
  test("a file that is still written is not thrown away before it is finished") { place in
    let desk = try await Desk(place, files(200))
    let edit = SpaceFolder.Edit(
      id: "f0", file: try desk.file("last", changed: start), base: "v1", savedAt: start,
      home: (parent: "", name: "f0"))
    try same(try await desk.folder.bin(edit), .trouble(.unfinished))
    try same(try desk.folder.deletions.entries().count, 0)
  }
  test("the app knows when there is something to do") { place in
    let desk = try await Desk(place, files(200))
    func wake() throws -> TimeInterval? { try desk.folder.board.state().wake.map { $0 - start.timeIntervalSince1970 } }
    try await desk.settle()
    desk.clock.now = start
    try same(try wake(), nil)
    desk.live["f0"] = try desk.lies("f0", "last", in: ".Trash")
    try await desk.remove(["f0"])
    try same(try wake(), Deletions.quiet)
    desk.space.lose = cut
    try await desk.settle()
    let later = try wake() ?? 0
    try check(later > Deletions.quiet, "\(later)")
    desk.space.lose = { _, _ in nil }
    desk.clock.now += 3600
    try await desk.settle()
    try same(try wake(), nil)
    let file = try desk.lies("new.mp4", "x", changed: desk.clock.now)
    desk.live["f1"] = file
    try same(try await desk.edit("f1", file: file), .trouble(.unfinished))
    try check(try wake() != nil)
  }
  test("a few files go in one request, and the system hears it when it asks again") { place in
    let desk = try await Desk(place, files(9))
    try check(isWaiting(try await desk.remove(ids(0..<3))))
    try check(isWaiting(try await desk.remove(["f3"], .erase)))
    let early = try await desk.folder.settle()
    try same(early.again, desk.clock.now.addingTimeInterval(Deletions.quiet))
    try same(desk.space.trashed, [])
    try check(try await desk.settle().isNews)
    try same(desk.space.trashed.map { $0.sorted() }, [ids(0..<4)])
    let replies = try await desk.remove(ids(0..<3))
    try same(try replies.map { try shown($0).state }, [.trashed, .trashed, .trashed])
    try same(try await desk.remove(["f3"], .erase), [.removed])
    try same(try desk.folder.outbox.binned(), ids(0..<3), "the trash of this Mac")
    try await desk.settle()
    try same(desk.space.trashed.count, 1)
    try same(try rested(desk), Board.State())
  }
  test("a file the server keeps comes back the way it went") { place in
    let desk = try await Desk(place, files(9))
    desk.space.mayDelete = false
    try await desk.remove(["f0"])
    try await desk.remove(["f1"], .erase)
    try check(try await desk.settle().isNews)
    let f0 = try shown(try await desk.edit("f0"))
    let f1 = try shown(try await desk.edit("f1"))
    try same(try await desk.remove(["f0"]), [.back(f0, .oldItem)])
    try same(try await desk.remove(["f1"], .erase), [.back(f1, .rejection)])
    let told = try desk.folder.board.event(.returned)?.entries
    try same(told?.map(\.item).sorted(), ["f0", "f1"])
    try same(told?.map(\.reason), [.noRight, .noRight])
    try check(isWaiting(try await desk.remove(["f0"])), "the next time it is another deletion")
  }
  test("what lay in a refused folder comes back with its reason") { place in
    let rows = [
      row("d", "folder"), row("c", in: "d", "catalog", name: "Catalogue"), row("v", in: "d"), row("w", in: "d")
    ]
    let desk = try await Desk(place, rows + files(20))
    desk.space.catalogs = ["c": ["v"]]
    try await desk.remove(["v", "w", "d"], .erase)
    try await desk.settle()
    try same(["d", "c", "v", "w"].map { desk.space.state($0) }, ["active", "active", "active", "trashed"])
    try same(try desk.folder.board.event(.returned)?.entries.map(\.item), ["v"], "the folder is not an event")
    try same(try desk.folder.board.event(.returned)?.entries.map(\.reason), [.inUse(["Catalogue"])])
  }
  test("a file in a refused folder has the reason of the folder") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("v", in: "d")] + files(20))
    try await desk.remove(["v", "d"], .erase)
    // Somebody has just put a file into it.
    desk.space.change("new", ["parentId": "d"])
    try await desk.settle()
    try same(desk.space.state("d"), "active")
    let told = try desk.folder.board.event(.returned)?.entries
    try same(told?.map(\.item), ["v"])
    try same(told?.map(\.reason), [.changed])
  }
  test("a catalogue has its ending on the disk only") { place in
    let desk = try await Desk(place, [row("c", "catalog", name: "Sheet 1.5")])
    try same(try shown(try await desk.edit("c", name: "Sheet 1.5.sotycatalog")).name, "Sheet 1.5")
    try same(desk.space.count("/items/update"), 0, "the system gave back the old name")
    try same(try shown(try await desk.edit("c", name: "Sheet 2.sotycatalog")).name, "Sheet 2")
    try same(try shown(try await desk.edit("c", name: "Sheet 3")).name, "Sheet 3", "the person took the ending away")
  }
  test("a catalogue is never thrown away from the folder") { place in
    let desk = try await Desk(place, [row("c", "catalog", name: "C")])
    let c = try shown(try await desk.edit("c"))
    try same(try await desk.remove(["c"]), [.back(c, .oldItem)])
    try same(try desk.folder.board.event(.returned)?.entries.map(\.reason), [.catalog])
    try await desk.settle()
    try same(desk.space.trashed, [])
  }
  test("emptying the trash of the Mac deletes nothing in the space") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0"])
    try await desk.settle()
    try await desk.remove(["f0"])
    // Somebody has brought it back, and this Mac has not shown that yet.
    desk.space.change("f0", ["state": "active"])
    try await desk.hear()
    try same(try await desk.folder.remove("f0", named: "f0", .erase, base: nil, fromTrash: true), .removed)
    try same(try desk.folder.outbox.binned(), [])
    try await desk.settle()
    try same(desk.space.state("f0"), "active")
  }
  test("what the person has put back at once never reaches the server") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0", "f1"])
    desk.live["f0"] = try desk.file("x")
    let bin = place.file(".Trash")
    try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
    try Data("x".utf8).write(to: bin.appendingPathComponent("f1"))
    desk.live["f1"] = bin.appendingPathComponent("f1")
    try await desk.settle()
    try same(desk.space.trashed, [["f1"]])
  }
  test("taken out of the trash and thrown back without a connection, nothing comes back to the space") { _ in
    // The space has not heard of it, or its answer was lost.
    for (loss, id) in [(FakeSpace.Loss.request, "f0"), (.answer, "f0"), (.request, "d"), (.answer, "d")] {
      let desk = try await Desk(try Place(), files(9) + [row("d", "folder"), row("g", in: "d")])
      let file = id == "d" ? "g" : id
      try desk.folder.outbox.setBase(of: file, to: "v1")
      desk.live[file] = try desk.lies(file, "mine", in: ".Trash")
      try await desk.throwAway(id)
      try same(desk.space.state(id), "trashed")
      desk.live[file] = try desk.lies(file, "mine")
      desk.space.lose = { _, asked in asked.path == "/items/restore" ? loss : nil }
      let taken = try await desk.edit(id, parent: "root", isFromTrash: true, isFolder: id == "d")
      try same(taken, .trouble(.unreachable))
      desk.space.lose = cut
      desk.live[file] = try desk.lies(file, "mine", in: ".Trash")
      // As the system does: again as long as it hears of an error, and never after an answer.
      var thrown = try await desk.remove([id])[0]
      desk.space.lose = { _, _ in nil }
      for _ in 0..<4 {
        try await desk.hear()
        try await desk.settle()
        if case .trouble = thrown { thrown = try await desk.remove([id])[0] }
      }
      try same(try shown(thrown).state, .trashed, "\(loss) \(id)")
      try same(desk.space.state(id), "trashed", "\(loss) \(id)")
      try same(try desk.folder.shown(id)?.state, .trashed, "\(loss) \(id)")
      try same(try desk.folder.outbox.binned(), [id])
      try check(try !desk.folder.mayLetGo(file), "the last copy is kept")
    }
  }
  test("a question goes when everything it is about is back in its place") { place in
    let desk = try await Desk(place, files(90))
    let ids = (0..<60).map { "f\($0)" }
    try await desk.remove(ids, .erase)
    try await desk.settle()
    try same(try desk.question().files, 60)
    for id in ids { desk.live[id] = try desk.lies(id, "x") }
    desk.space.lose = cut
    try await desk.settle()
    try same(try desk.folder.board.state().questions, [])
  }
  test("what is deleted while the system looks for the others is looked for too") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0"])
    var isFirst = true
    desk.space.meanwhile = { asked in
      guard isFirst, asked.path.hasSuffix("/changes") else { return }
      isFirst = false
      desk.clock.now.addTimeInterval(1)
      _ = try? await desk.remove(["f1"])
    }
    try await desk.settle()
    try check(!isFirst)
    desk.live["f1"] = try desk.lies("f1 2", "x")
    try await desk.settle()
    try same(desk.space.trashed, [["f0"]])
  }
  test("a file that is put back under another name while its deletion is on its way comes back") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0"])
    // The server has done it, and nobody here knows yet.
    desk.space.lose = { _, asked in asked.path == "/items/trash" ? .answer : nil }
    try await desk.settle()
    try same(desk.space.state("f0"), "trashed")
    desk.space.lose = { _, _ in nil }
    desk.live["f0"] = try desk.lies("f0 2", "x")
    _ = try await desk.edit("f0", name: "f0 2")
    desk.clock.sleep(120)
    try await desk.settle()
    try same(desk.space.state("f0"), "active")
  }
  test("the system is not asked about every file that has vanished") { place in
    let desk = try await Desk(place, files(60) + [row("d", "folder")] + files(60, in: "d", prefix: "g"))
    _ = try desk.lies("else", "x")
    try await desk.remove((0..<60).map { "f\($0)" }, .erase)
    try await desk.settle()
    try same(try desk.question().files, 60)
    try same(desk.sought, ["root"])
    try await desk.remove((0..<60).map { "g\($0)" } + ["d"], .erase)
    try await desk.settle()
    try same(try desk.question().files, 120)
    try same(desk.sought, ["root", "root"], "they went with their folder")
  }
  test("the files of a new folder in the place of a deleted one are not those that have vanished") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(60, in: "d") + files(60, prefix: "g"))
    let new = try desk.lies("else", "x").deletingLastPathComponent().appendingPathComponent("d")
    try FileManager.default.createDirectory(at: new, withIntermediateDirectories: true)
    for id in ids(0..<60) { try Data("x".utf8).write(to: new.appendingPathComponent(id)) }
    desk.holders["d"] = "another"
    try await desk.remove(ids(0..<60) + ["d"], .erase)
    try await desk.settle()
    try same(try desk.question().files, 60)
    try same(desk.sought, ["root", "d"], "only the folder itself")
  }
  test("two deleted folders that lie in each other here are looked for once") { place in
    let desk = try await Desk(place, [row("a", "folder"), row("b", in: "a", "folder")] + files(9))
    _ = try desk.lies("else", "x")
    // The colleague has taken b out of a and laid a into it. Only the second is known here.
    try await desk.remove(["a", "b"], .erase)
    desk.space.change("a", ["parentId": "b", "metaV": 2])
    try await desk.hear()
    try same(try desk.folder.mirror.item("a")?.parentId, "b")
    try same(try desk.folder.mirror.item("b")?.parentId, "a")
    try await desk.settle()
    try same(desk.sought.sorted(), ["a", "b"])
  }
  test("a file that was taken out of a deleted folder does not go with it") { place in
    let desk = try await Desk(place, [row("d", "folder"), row("e", "folder")] + files(2, in: "d") + files(9, prefix: "g"))
    desk.space.lose = { _, asked in asked.path.hasSuffix("/items/update") ? .request : nil }
    try same(try await desk.edit("f0", parent: "e"), .trouble(.unreachable))
    desk.live["f0"] = try desk.lies("f0", "x")
    try await desk.remove(["d"], .erase)
    desk.space.lose = { _, _ in nil }
    let settled = try await desk.settle()
    try same(desk.space.trashed, [])
    try same(settled.again, desk.clock.now.addingTimeInterval(60))
    // The server has refused the move, and the person sees why.
    try desk.folder.outbox.close("update:f0")
    try desk.folder.board.change { $0.problems = [.init(item: "f0", name: "f0", code: "INTERNAL", at: 0)] }
    desk.clock.sleep(60)
    try await desk.settle()
    try same(desk.space.trashed, [])
    try desk.folder.board.change { $0.problems = [] }
    _ = try await desk.edit("f0", parent: "e")
    // Another file that waits has nothing to do with it.
    desk.space.lose = { _, asked in asked.path.hasSuffix("/items/update") ? .request : nil }
    try same(try await desk.edit("g0", name: "g0 2"), .trouble(.unreachable))
    desk.live["g0"] = try desk.lies("g0 2", "x")
    desk.clock.sleep(60)
    try await desk.settle()
    try same(desk.space.trashed, [["d"]])
    try same(desk.space.state("f0"), "active")
  }
  test("a file leaves a deleted folder though its content is refused") { _ in
    for why in ["QUOTA", "UNKNOWN", "it is still written"] {
      let rows = [row("d", "folder"), row("e", "folder")] + files(2, in: "d") + files(9, prefix: "g")
      let desk = try await Desk(try Place(), rows)
      let isWritten = why == "it is still written"
      if !isWritten { desk.space.instead["/uploads"] = [.refused(409, why)] }
      desk.live["f0"] = try desk.lies("f0", "new", changed: isWritten ? start : start.addingTimeInterval(-60))
      let reply = try await desk.edit("f0", parent: "e", file: desk.live["f0"], base: "v1", home: "d")
      let wanted = ["QUOTA": SpaceFolder.Trouble.room, "UNKNOWN": .refused("UNKNOWN")][why] ?? .unfinished
      try same(reply, .trouble(wanted), "the person still hears of it")
      try same(desk.space.rows["f0"]?["parentId"] as? String, "e", why)
      try await desk.remove(["d"], .erase)
      try await desk.settle()
      try same(desk.space.trashed, [["d"]], why)
      try same(desk.space.state("f0"), "active", why)
    }
  }
  test("a folder waits for a file that is still written and was taken out of it, and nothing else does") { place in
    let rows = [row("d", "folder"), row("e", "folder")] + files(2, in: "d") + files(9, prefix: "g")
    let desk = try await Desk(place, rows)
    let file = try desk.lies("f0", "new", changed: start)
    desk.live["f0"] = file
    try same(try await desk.edit("f0", file: file, base: "v1", home: "d"), .trouble(.unfinished))
    // The system tells of the new folder of the file only when it asks about it again.
    try await desk.remove(["d"], .erase)
    try await desk.settle()
    try same(try desk.folder.board.state().waiting, 1, "the window does not say that all is done")
    try await desk.remove(["g0"], .erase)
    try await desk.settle()
    try same(desk.space.trashed, [["g0"]])
    try check(!desk.sought.contains("d"), "the long look is for what can go")
    _ = try await desk.edit("f0", parent: "e", file: file, base: "v1", home: "d")
    desk.clock.sleep(60)
    try await desk.settle()
    try same(desk.space.trashed, [["g0"], ["d"]])
    try same(desk.space.state("f0"), "active")
    try same(try desk.folder.board.state().waiting, 0)
  }
  test("a folder that is back in its place is found with its files without a connection") { place in
    let desk = try await Desk(place, [row("d", "folder")] + files(60, in: "d"))
    try await desk.remove(ids(0..<60) + ["d"], .erase)
    try await desk.settle()
    try same(try desk.question().files, 60)
    let folder = try desk.lies("else", "x").deletingLastPathComponent().appendingPathComponent("d")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    desk.live["d"] = folder
    for id in ids(0..<60) {
      try Data("x".utf8).write(to: folder.appendingPathComponent(id))
      desk.live[id] = folder.appendingPathComponent(id)
    }
    desk.space.lose = cut
    try await desk.settle()
    try same(try desk.folder.board.state().questions, [])
  }
  test("what is put back while the server hears of the deletion before it does not go") { place in
    let desk = try await Desk(place, files(9))
    _ = try desk.lies("else", "x")
    desk.space.lose = cut
    for id in ["f0", "f1"] {
      try await desk.remove([id])
      try await desk.settle()
    }
    desk.space.lose = { _, _ in nil }
    desk.space.meanwhile = { asked in
      if asked.path == "/items/trash" { desk.live["f1"] = try? desk.lies("f1", "x") }
    }
    desk.clock.sleep(120)
    try await desk.settle()
    try await desk.settle()
    try same(desk.space.trashed, [["f0"]])
  }
  test("what is put back between two requests of one deletion does not go") { place in
    let desk = try await Desk(place, files(2_000))
    _ = try desk.lies("else", "x")
    try await desk.remove(ids(0..<600), .erase)
    try await desk.settle()
    desk.space.meanwhile = { asked in
      if asked.path == "/items/trash" { desk.live["f599"] = try? desk.lies("f599", "x") }
    }
    try await desk.answer(.delete)
    try same(desk.space.trashed.map(\.count), [500, 99])
    try same(desk.space.state("f599"), "active")
    try same(try desk.folder.board.event(.returned), nil, "the person has done it, and is not told")
    try same(try desk.folder.board.state().questions, [])
  }
  test("a folder that is put back between two requests comes back with its files, and nobody is told") { place in
    let desk = try await Desk(place, files(2_000) + [row("z", "folder")] + files(3, in: "z", prefix: "g"))
    let folder = try desk.lies("else", "x").deletingLastPathComponent().appendingPathComponent("z")
    try await desk.remove(ids(0..<600) + ["g0", "g1", "g2", "z"], .erase)
    try await desk.settle()
    desk.space.meanwhile = { asked in
      guard asked.path == "/items/trash", desk.live["z"] == nil else { return }
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      desk.live["z"] = folder
      for id in ["g0", "g1", "g2"] {
        desk.live[id] = folder.appendingPathComponent(id)
        try? Data("x".utf8).write(to: folder.appendingPathComponent(id))
      }
    }
    try await desk.answer(.delete)
    try same(desk.space.trashed.map(\.count), [500, 100])
    try check(desk.isLive(["z", "g0", "g1", "g2"]))
    try same(try desk.folder.board.event(.returned), nil)
    try same(try await desk.remove(["g0"]), [.trouble(.waits)], "a new deletion is not taken for the old one")
  }
  test("a question that is answered during the look waits for its own") { place in
    let desk = try await Desk(place, files(300))
    _ = try desk.lies("else", "x")
    try await desk.remove(ids(0..<60), .erase)
    try await desk.settle()
    desk.space.lose = cut
    try await desk.answer(.delete)
    try await desk.remove(ids(60..<130), .erase)
    try await desk.settle()
    let asked = try desk.question()
    let deletions = try Deletions(folder: place.file("deletions"), mirror: Mirror(folder: place.folder))
    desk.seeks = { id in
      if id == "f0" { _ = try? deletions.answer(.delete, to: asked.group, shown: asked.files, now: desk.clock.now) }
    }
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(120)
    try await desk.settle()
    try same(desk.space.trashed.map(\.count), [60], "nobody has looked for the others yet")
    desk.live["f60"] = try desk.lies("f60 2", "x")
    try await desk.settle()
    try same(desk.space.trashed.map(\.count), [60, 69])
    try same(desk.space.state("f60"), "active")
  }
  test("what is deleted again during the look is deleted") { place in
    let desk = try await Desk(place, files(90))
    try await desk.remove(ids(0..<20))
    desk.live["f0"] = try desk.lies("f0 2", "x")
    desk.seeks = { id in
      guard id == "f19", desk.live["f0"] != nil else { return }
      desk.live["f0"] = nil
      _ = try? await desk.remove(["f0"])
    }
    try await desk.settle()
    try same(desk.space.state("f0"), "active")
    try await desk.settle()
    try same(desk.space.state("f0"), "trashed")
  }
  test("what was found, deleted and put back during one look is looked for again") { place in
    let desk = try await Desk(place, files(90))
    try await desk.remove(ids(0..<20))
    desk.live["f0"] = try desk.lies("f0 2", "x")
    desk.seeks = { id in
      guard id == "f19", desk.live["f0"] != nil else { return }
      desk.live["f0"] = nil
      _ = try? await desk.remove(["f0"])
      desk.clock.now.addTimeInterval(Deletions.quiet + 1)
      desk.live["f0"] = try? desk.lies("f0 3", "x")
      desk.seeks = { _ in }
    }
    try await desk.settle()
    try same(desk.space.state("f0"), "active", "nobody has looked for it since")
    try await desk.settle()
    try same(desk.space.state("f0"), "active")
    try same(desk.space.trashed.map(\.count), [19])
  }
  test("a file that was put back is found when Soty has renamed it meanwhile") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0"])
    desk.space.change("f0", ["name": "theirs", "metaV": 2])
    try await desk.hear()
    desk.live["f0"] = try desk.lies("f0", "x")
    try await desk.settle()
    try same(desk.space.count("/items/trash"), 0)
  }
  test("a file whose new name the server has not taken is not deleted when it is put back") { place in
    let desk = try await Desk(place, files(9))
    desk.space.lose = { _, asked in asked.path.hasSuffix("/items/update") ? .request : nil }
    try same(try await desk.edit("f0", name: "f0 2"), .trouble(.unreachable))
    try await desk.remove(["f0", "f1"])
    desk.live["f0"] = try desk.lies("f0 2", "x")
    desk.space.lose = { _, _ in nil }
    try await desk.settle()
    try same(desk.space.trashed, [["f1"]])
  }
  test("a file that was put back under another name was not deleted") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0", "f1"])
    desk.live["f0"] = try desk.lies("f0 2", "x")
    desk.space.lose = { _, asked in asked.path.hasSuffix("/items/update") ? .request : nil }
    try same(try await desk.edit("f0", name: "f0 2"), .trouble(.unreachable), "the new name has not come through")
    desk.space.lose = { _, _ in nil }
    try await desk.settle()
    try same(desk.space.trashed, [["f1"]])
  }
  test("a deletion stands when another file has come into the place") { place in
    let desk = try await Desk(place, files(9))
    try await desk.remove(["f0", "f1"])
    for id in ["f0", "f1"] { desk.live[id] = try desk.lies(id, "x") }
    // The system says whose file each of them is.
    desk.holders = ["f0": "new", "f1": "f1"]
    try await desk.settle()
    try same(desk.space.trashed, [["f0"]])
  }
  test("of two files the one that was put back stays, whatever was lost") { _ in
    for loss in [FakeSpace.Loss.request, .answer] {
      let desk = try await Desk(try Place(), files(9))
      try await desk.remove(["f0", "f1"])
      desk.space.lose = { _, asked in asked.path == "/items/trash" ? loss : nil }
      try await desk.settle()
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(120)
      try same(try shown(try await desk.edit("f0", parent: "root")).state, .active)
      try await desk.settle()
      try same(desk.space.state("f0"), "active", "\(loss)")
      try same(desk.space.state("f1"), "trashed", "\(loss)")
      try same(try desk.folder.outbox.count(), 0)
    }
  }
  test("a deleted file that a launch has used is told about") { place in
    let desk = try await Desk(place, files(9))
    desk.space.launches = ["Launch 1": ["f0"], "Launch 2": ["f0", "f1"]]
    try await desk.remove(ids(0..<3))
    try await desk.settle()
    let told = try desk.folder.board.event(.launched)?.entries
    try same(told?.map(\.item), ["f0", "f1"])
    try same(told?.map(\.reason), [.launched(["Launch 1", "Launch 2"]), .launched(["Launch 2"])])
    try same(try desk.folder.board.event(.returned), nil)
  }
  test("«put back» at the notice of a launch brings back all that went with the file") { place in
    let desk = try await Desk(place, files(9))
    desk.space.launches = ["Launch": ["f0"]]
    try await desk.remove(ids(0..<3))
    try await desk.settle()
    try await desk.remove(["f5"])
    try await desk.settle()
    guard let group = try desk.folder.board.event(.launched)?.entries.first?.group else {
      throw Broken(description: "the button is about nothing")
    }
    // The app writes it down, the extension does it, and there is no connection yet.
    desk.space.lose = cut
    try check(try Outbox(folder: place.folder).wantBack(party: group))
    _ = try await desk.settle()
    try same(try desk.folder.board.state().waiting, 1)
    try same(try desk.folder.board.event(.launched)?.entries.count, 1, "it is not back yet")
    try await desk.open()
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(120)
    try check(try await desk.settle().isNews)
    try check(desk.isLive(ids(0..<3)))
    try same(desk.space.state("f5"), "trashed", "it went by itself")
    try same(try desk.folder.board.event(.launched), nil)
    try same(try rested(desk), Board.State())
    try check(try !desk.folder.outbox.wantBack(party: group), "it is over")
  }
  test("«put back» leaves what was thrown away just now in the trash of this Mac") { place in
    let desk = try await Desk(place, files(9))
    desk.space.launches = ["Launch": ["f0"]]
    try await desk.throwAway("f0")
    let group = try desk.folder.board.event(.launched)?.entries.first?.group ?? ""
    try await desk.remove(["f5"])
    try check(try desk.folder.outbox.wantBack(party: group))
    try same(try desk.folder.outbox.binned(), ["f0", "f5"])
    _ = try await desk.folder.settle()
    try check(desk.isLive(["f0", "f5"]))
    try same(try desk.folder.outbox.binned(), ["f5"])
  }
  test("what the notice of a launch cannot bring back is named with its day") { place in
    let desk = try await Desk(place, files(70))
    desk.space.launches = ["Launch": ["f0"]]
    try await desk.remove(ids(0..<60))
    try await desk.settle()
    try await desk.answer(.delete)
    let went = desk.clock.now
    let group = try desk.folder.board.event(.launched)?.entries.first?.group ?? ""
    desk.space.isFull = true
    try check(try desk.folder.outbox.wantBack(party: group))
    try await desk.settle()
    let until = went.addingTimeInterval(SpaceFolder.trash).timeIntervalSince1970
    try same(try desk.folder.board.state().left, [.init(group: group, files: 60, until: until)])
    try same(try desk.folder.board.event(.launched), nil)
  }
  test("nobody remembers a deletion longer than the trash does") { place in
    let outbox = try Outbox(folder: place.folder)
    func party(_ group: String, _ at: Date) -> Deletions.Gone {
      .init(group: group, at: at.timeIntervalSince1970, all: 0, files: ["f": 1])
    }
    try outbox.remember(party("old", start))
    try outbox.remember(party("new", start.addingTimeInterval(SpaceFolder.trash + 1)))
    try check(try !outbox.wantBack(party: "old"))
    try check(try outbox.wantBack(party: "new"))
    try same(try outbox.wantedBack().map(\.group), ["new"])
  }
}

private func questionTests() {
  test("sixty files wait for the person, over a restart and as long as it takes") { place in
    let desk = try await Desk(place, files(60))
    try check(isWaiting(try await desk.remove(ids(0..<60))))
    try await desk.settle()
    let question = try desk.question()
    try same(question, .init(group: question.group, files: 60, gone: 0, until: nil, folder: nil, catalogs: 0))
    desk.clock.sleep(3 * day)
    try await desk.open()
    try await desk.settle()
    try same(try desk.question(), question)
    try same(desk.space.trashed, [])
    try same(try desk.folder.board.state().waiting, 0, "they wait for the person and not for the server")
    try await desk.answer(.delete)
    try same(desk.space.live().count, 0)
    try same(try desk.folder.board.state().questions, [])
    try same(try shown(try await desk.remove(["f59"])[0]).state, .trashed)
  }
  test("«put back» brings back what had gone before the question too") { place in
    let desk = try await Desk(place, files(200))
    try await desk.remove(ids(0..<50))
    try await desk.settle()
    try await desk.remove(ids(0..<50))
    try same(desk.space.live().count, 150)
    let went = desk.clock.now
    try await desk.remove(ids(50..<60))
    try await desk.settle()
    let question = try desk.question()
    try same([question.files, question.gone], [60, 50])
    try same(question.until, went.addingTimeInterval(SpaceFolder.trash).timeIntervalSince1970)
    // Without a connection what was held back returns at once.
    desk.space.lose = cut
    try await desk.answer(.putBack)
    for reply in try await desk.remove(ids(50..<60)) {
      guard case .back(_, .oldItem) = reply else { throw Broken(description: "\(reply)") }
    }
    try same(try desk.folder.board.state().questions, [])
    try same(try desk.folder.board.state().waiting, 1)
    desk.space.lose = { _, _ in nil }
    desk.clock.sleep(120)
    try await desk.settle()
    try same(desk.space.live().count, 200)
    try same(try desk.folder.outbox.binned(), [])
    try same(try rested(desk), Board.State())
    try same(try desk.folder.board.event(.returned), nil, "the person knows it")
  }
  test("what cannot be brought back is named with its day") { place in
    let desk = try await Desk(place, files(200))
    try await desk.remove(ids(0..<50))
    try await desk.settle()
    let until = desk.clock.now.addingTimeInterval(SpaceFolder.trash).timeIntervalSince1970
    try await desk.remove(ids(50..<60))
    try await desk.settle()
    desk.space.isFull = true
    try await desk.answer(.putBack)
    let left = try desk.folder.board.state().left
    try same(left.map(\.files), [50])
    try same(left.map(\.until), [until])
    try same(desk.space.live().count, 150)
    try same(try desk.folder.deletions.entries(), [:])
  }
  test("fewer than ten agreed to still count for the server") { place in
    let desk = try await Desk(place, files(30))
    try await desk.remove(ids(0..<10))
    try await desk.settle()
    try same(try desk.question().files, 10)
    for id in ids(0..<3) { desk.space.change(id, ["state": "trashed"]) }
    try await desk.hear()
    try await desk.settle()
    try same(try desk.question().files, 7)
    try await desk.answer(.delete)
    try same(desk.space.live().count, 20)
    // Three are few here, and with those seven they are ten there.
    try await desk.remove(ids(10..<13))
    try await desk.settle()
    try same(try desk.question().files, 10)
    try same(desk.space.live().count, 20)
    try await desk.answer(.delete)
    try same(desk.space.live().count, 17)
    // Now all of it is agreed to, and the count begins at nothing on both sides.
    try await desk.remove(ids(13..<16))
    try await desk.settle()
    try same(try desk.folder.board.state().questions, [])
    try same(desk.space.live().count, 14)
  }
  test("the server has forty seconds for the trash, and thirty for everything else") { place in
    let desk = try await Desk(place, files(200))
    try await desk.remove(["f0"])
    try await desk.settle()
    _ = try shown(try await desk.edit("f0", parent: "root"))
    _ = try shown(try await desk.add("films", nil, .folder))
    let patience = Dictionary(desk.space.asked.map { ($0.path, $0.request.timeoutInterval) }) { one, _ in one }
    for (path, time) in ["/items/trash": 40, "/items/restore": 40, "/folders": 30, "/changes": 30] as [String: Double] {
      try same(patience[path], time, path)
    }
  }
  test("what the server was too slow for is repeated as it was, ten times") { place in
    let desk = try await Desk(place, files(200))
    func bodies(_ path: String) -> [Data?] { desk.space.asked.filter { $0.path == path }.map(\.request.httpBody) }
    let slow = FakeServer.Answer.refused(500, "INTERNAL")
    desk.space.instead = ["/items/trash": Array(repeating: slow, count: 10)]
    try await desk.remove(["f0"])
    for _ in 0..<20 {
      if try !desk.folder.board.state().problems.isEmpty { break }
      desk.clock.sleep(60)
      try await desk.settle()
    }
    try same(bodies("/items/trash").count, 10)
    try same(try desk.folder.board.state().problems.map(\.code), ["INTERNAL"])
    try check(desk.isLive(["f0"]))
    desk.clock.sleep(Outbox.hour)
    try await desk.settle()
    try same(desk.space.state("f0"), "trashed")
    try same(bodies("/items/trash").count, 11)
    try same(Set(bodies("/items/trash")).count, 1)
    try await desk.remove(["f0"])
    try same(try desk.folder.board.state().problems, [])
    // ⌘Z is one call of the system, and it hears nothing before it is over.
    desk.space.instead = ["/items/restore": [slow, slow, slow]]
    try same(try shown(try await desk.edit("f0", parent: "root")).state, .active)
    try same(bodies("/items/restore").count, 4)
    try same(Set(bodies("/items/restore")).count, 1)
  }
  test("a question of the server is asked with its number") { place in
    let desk = try await Desk(place, files(9))
    desk.space.instead["/items/trash"] = [.refused(409, "CONFIRM_MANY", ["files": 70])]
    try await desk.remove(["f0"])
    try await desk.settle()
    try same(try desk.question().files, 70)
    try same(desk.space.state("f0"), "active")
    try await desk.answer(.delete)
    try same(desk.space.trashed, [["f0"]])
  }
  test("more files than one request takes go in several") { place in
    let desk = try await Desk(place, files(501))
    let gone = ids(0..<501).map { Vanished(id: $0, seen: 10, baseContentV: nil) }
    try desk.folder.deletions.add(gone, now: desk.clock.now)
    try await desk.settle()
    try await desk.answer(.delete)
    try same(desk.space.trashed.map(\.count), [500, 1])
    try same(desk.space.live().count, 0)
  }
}

// Files on the disk that cannot be read -----------------------------------------------------------------

private func damageTests() {
  test("a group that cannot be read is counted anew, and the person is asked") { place in
    for damage in [{ $0.dropLast(9) }, { _ in Data("noise".utf8) }, { _ in Data() }] as [(Data) -> Data] {
      let desk = try await Desk(try Place(), files(100))
      try await desk.remove(["f0", "f1"])
      let folder = desk.place.file("deletions")
      for name in try FileManager.default.contentsOfDirectory(atPath: folder.path) where name.hasSuffix(".group") {
        let file = folder.appendingPathComponent(name)
        try damage(Data(contentsOf: file)).write(to: file)
      }
      try await desk.open()
      try check(try await desk.settle().isNews, "the system asks again")
      try same(desk.space.trashed, [])
      try check(isWaiting(try await desk.remove(["f0", "f1"])))
      try await desk.settle()
      try same(try desk.question().files, 2)
      try same(desk.space.trashed, [])
    }
  }
  test("whatever file of the core is ruined, nothing is deleted and nothing is lost") { _ in
    for name in ["mirror-1.sqlite", "outbox.sqlite", "board/state.json", "board/returned.json"] {
      let desk = try await Desk(try Place(), files(100))
      try await desk.remove(ids(0..<60))
      try await desk.settle()
      desk.space.lose = cut
      try same(try await desk.add("a.mp4", desk.file("mine")), .trouble(.unreachable))
      desk.space.lose = { _, _ in nil }
      desk.clock.sleep(60)
      try await desk.ruin(name)
      try await desk.settle()
      try same(try desk.question().files, 60, name)
      try same(desk.space.trashed, [], name)
      try check(isWaiting(try await desk.remove(ids(0..<60))), name)
      try same(try shown(try await desk.add("a.mp4", desk.file("mine"))).name, "a.mp4", name)
      try same(desk.space.live().count, 101, name)
      try await desk.answer(.putBack)
      try same(desk.space.live().count, 101, name)
    }
  }
  test("a list of unfinished files that is ruined keeps none of them back") { place in
    let desk = try await Desk(place)
    let live = try desk.lies("a.mp4", "whole", changed: start)
    try same(try await desk.add("a.mp4", live), .trouble(.unfinished))
    try await desk.ruin("outbox.sqlite")
    try same(try desk.folder.outbox.unfinished(), [])
    desk.clock.sleep(10)
    try check(try await desk.folder.settle().isNews, "the system is told all the same")
    _ = try shown(try await desk.add("a.mp4", live))
    try same(desk.space.live().count, 1)
  }
}

extension Desk {
  /// Noise in the place of a file, while nobody has it open.
  fileprivate func ruin(_ name: String) async throws {
    close()
    let url = place.file(name)
    for tail in ["-wal", "-shm"] { try? FileManager.default.removeItem(atPath: url.path + tail) }
    try Data(repeating: 0x41, count: 4096).write(to: url)
    try await open()
  }
}
