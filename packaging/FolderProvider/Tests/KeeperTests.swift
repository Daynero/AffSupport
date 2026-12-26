import Foundation

private let domain = Home.domain()
private let site = "https://soty.test/team/\(studio)"
private let window = "\(site)?spaceFolder=1"

/// The list and the queue say of both files that the space has them.
private func sent() async throws -> Home {
  let place = try Place()
  let home = Home(place, [row("old.txt", contentV: try place.content("old").id)])
  try await home.turnOn()
  home.space.change("new.txt", row("new.txt", contentV: try place.content("new").id))
  await home.keeper.awoke()
  await home.settle()
  for text in ["old", "new"] {
    try home.put("\(text).txt", text)
    try home.outbox().setBase(of: "\(text).txt", to: place.content(text).id)
  }
  return home
}
/// Two files were thrown away in the folder. Soty has erased one of them and has the other in its trash.
private func thrown() async throws -> Home {
  let place = try Place()
  let home = Home(place, try ["still", "gone"].map { row("\($0).txt", contentV: try place.content($0).id) })
  try await home.turnOn()
  for id in ["still.txt", "gone.txt"] { home.space.change(id, ["state": "trashed"]) }
  await home.keeper.awoke()
  await home.settle()
  for text in ["still", "gone"] {
    let id = "\(text).txt"
    try home.put(".Trash/\(id)", text)
    try home.outbox().bin(try Mirror(folder: home.shelf()).item(id)!, as: id)
    try home.outbox().setBase(of: id, to: place.content(text).id)
    try home.outbox().database.run("insert into stays values(?, ?, 1, null)", id, Outbox.Stay.kept.rawValue)
  }
  home.space.erase("gone.txt")
  await home.keeper.awoke()
  await home.settle()
  return home
}
private let both = ["Студія/new.txt": "new", "Студія/old.txt": "old"]

private extension Dictionary where Key == String, Value == String {
  /// The day and the minute are left out: the tests run in every time zone.
  var short: [String: String] {
    Dictionary(uniqueKeysWithValues: map { path, text in
      let parts = path.components(separatedBy: "/")
      return ("\(parts[0].prefix { $0 != "," })/\(parts.dropFirst().joined(separator: "/"))", text)
    })
  }
}

func keeperTests() {
  turningOnTests()
  leavingTests()
  livingTests()
  roomTests()
}

// Turning on -------------------------------------------------------------------------------------------

private func turningOnTests() {
  test("until the page asks for a folder nothing is asked of the Mac and of the server") { place in
    let home = Home(place, key: "key")
    await home.settle()
    await home.keeper.awoke()
    try same(await home.ask(.signedIn, anna, nil), FolderReply())
    try same(await home.ask(.signOut, anna, nil), FolderReply())
    try same(await home.ask(.turnOff) { $0.when = "aside" }, FolderReply(error: .notFound))
    try same(await home.ask(.limit) { $0.limit = "10" }, FolderReply(error: .notFound))
    await home.later(7200)
    try same(home.mac.did, [])
    try same(home.mac.notices, [])
    try same(home.space.asked.count, 0)
    try same(home.wire.said, [])
    try same(await home.keeper.board(), FolderBoard())
    try same(FileManager.default.fileExists(atPath: place.file("group").path), false)
  }
  test("a folder is turned on, shown once, and only then may Soty ask about notices") { place in
    let home = Home(place, [row("a"), row("b")])
    home.mac.isLetIn = false
    let pass = await home.ask(.prepare).pass
    try same(pass?.hostHash, host)
    try same(await home.ask(.prepare).pass, pass, "the page asks again when it has not heard")
    try check(await home.ask(.prepare) { $0.fresh = true }.pass?.tokenHash != pass?.tokenHash)
    try same(await home.keeper.board().folders, [], "the server has not said yes")
    try same(await home.connect(), FolderReply())
    try check([.connecting, .enable].contains(try await home.folder().phase))
    await home.keeper.rest()
    await home.settle()
    let waiting = try await home.folder()
    try same(waiting.phase, .enable)
    try same(waiting.name, "Студія")
    try same(home.mac.count("notices"), 0)
    home.mac.set(domain, isEnabled: true)
    await home.settle()
    let folder = try await home.folder()
    try same(folder.phase, .on)
    try same(folder.total, 2)
    try same(folder.connection, "good")
    try same(home.mac.count("add Студія"), 1)
    try same(home.mac.count("show \(domain)"), 1)
    try same(home.mac.count("notices"), 1)
    try same(await home.ask(.prepare), FolderReply(error: .connected))
    home.open()
    await home.settle()
    try same(home.mac.count("show \(domain)"), 1)
    try same(home.mac.count("add Студія"), 1)
  }
  test("a new extension is waited for, and what the system refuses leaves nothing behind") { place in
    let home = Home(place)
    home.mac.early = 3
    try await home.turnOn()
    try same(home.mac.count("add Студія"), 4)
    try same(try await home.folder().phase, .on)

    home.mac.early = 1000
    try await home.turnOn(anna, archive, name: "Архів")
    let failed = await home.keeper.board()
    try same(failed.failed, .init(team: archive, person: anna, why: .system))
    try same(failed.folders.map(\.team), [studio])
    try same(FileManager.default.fileExists(atPath: home.shelf(Home.domain(archive)).path), false)
    try same(home.space.count("/unmount"), 1)
    (home.mac.early, home.mac.addTrouble) = (0, CocoaError(.fileWriteOutOfSpace))
    try await home.turnOn(anna, archive, name: "Архів")
    try same(await home.keeper.board().failed?.why, .noRoom)
    home.mac.addTrouble = nil
    _ = await home.ask(.prepare, anna, archive)
    try same(await home.keeper.board().failed, nil)
  }
  test("without the yes of the server there is no folder") { place in
    let home = Home(place)
    try same(await home.connect(), FolderReply(error: .notFound), "nothing was prepared")
    _ = await home.ask(.prepare)
    home.clock.now.addTimeInterval(3601)
    try same(await home.connect(), FolderReply(error: .notFound), "it was too long ago")
    try same(await home.connect("ANNA"), FolderReply(error: .invalid))
    await home.settle()
    try same(await home.keeper.board().folders, [])
    try same(home.mac.count("add Студія"), 0)
  }
  test("a pass that is over is replaced, and the folder and its queue stay") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "new", name: "new.mp4")]
    try home.board().change { $0.connection = .signIn }
    await home.later(11)
    try same(try await home.folder().connection, "sign-in")
    let old = try home.cupboard.passes(domain)?.token()
    try check(await home.ask(.prepare).pass != nil)
    try same(try home.cupboard.passes(domain)?.token(), old, "the server may still say no")
    try same(await home.connect(name: "Нова студія"), FolderReply())
    await home.settle()
    let folder = try await home.folder()
    try same(folder.connection, "good")
    try same(folder.name, "Студія", "as the Finder calls it")
    try same(folder.unsent, 1)
    try check(try home.cupboard.passes(domain)?.token() != old)
    try same(home.mac.count("resolved signIn"), 1)
    try same(home.mac.did.filter { $0.hasPrefix("add") || $0.hasPrefix("remove") }.count, 1)
  }
}

// The way out ------------------------------------------------------------------------------------------

private func leavingTests() {
  test("whatever takes a folder away, what was not sent is put aside before it") { place in
    let ways: [(name: String, reason: String, go: (Home) async throws -> Void)] = [
      ("turned off", "вимкнули", { home in _ = await home.ask(.turnOff) { $0.when = "aside" } }),
      ("signed out", "вийшли", { home in _ = await home.ask(.signOut, anna, nil) }),
      ("another person", "інша людина", { home in _ = await home.ask(.signedIn, boris, nil) }),
      ("another person's folder", "інша людина", { home in try await home.turnOn(boris, archive, name: "Архів") }),
      ("the folders are switched off", "Доступу", { home in
        try home.board().change { $0.connection = .removed }
      })
    ]
    for (number, way) in ways.enumerated() {
      let inner = try Place()
      let home = Home(inner, [row("sent.txt", contentV: try inner.content("sent").id), row("edited.txt")])
      try await home.turnOn()
      try home.put("sent.txt", "sent")
      try home.put("edited.txt", "edited")
      try home.put("Нова/new.txt", "new")
      let wanted = ["Студія/edited.txt": "edited", "Студія/Нова/new.txt": "new"]
      var before: [String: String] = [:]
      home.mac.beforeRemoval = { _ in before = home.aside().short }
      try await way.go(home)
      await home.keeper.rest()
      await home.settle()
      try same(before, wanted, "\(way.name): not there before the folder went")
      try same(home.aside().short, wanted, way.name)
      try check(home.note()?.contains(way.reason) == true, "\(way.name): \(home.note() ?? "no note")")
      try same(home.mac.isKnown(domain), false, way.name)
      try same(home.space.count("/unmount"), 1, way.name)
      try same(FileManager.default.fileExists(atPath: home.shelf().path), false, way.name)
      let board = await home.keeper.board()
      try same(board.folders.filter { $0.person == anna }, [], way.name)
      try same(board.aside, [.init(team: studio, person: anna, files: 2)], way.name)
      // Who has turned it off sees the files; the others hear about them.
      let shown = home.mac.did.filter { $0.hasPrefix("show Студія") }.count
      try same(shown, number == 0 ? 1 : 0, way.name)
      try same(home.mac.notices.filter { $0.id == "\(domain).leaving" }.count, number == 0 ? 0 : 1, way.name)
    }
  }
  test("the server switches the folders off, and they go with what was not sent beside") { place in
    let ways: [(code: String, reason: String?, word: String)] = [
      ("FOLDER_OFF", nil, "Доступу"), ("RIGHT_LOST", nil, "Доступу"), ("MOUNT_CLOSED", "RIGHT_LOST", "Доступу"),
      ("MOUNT_CLOSED", "SIGNED_OUT", "вийшли"), ("MOUNT_CLOSED", "UNMOUNTED", "вимкнули")
    ]
    for (code, reason, word) in ways {
      let home = Home(try Place(), [row("a")])
      try await home.turnOn()
      try home.put("new.txt", "new")
      home.space.instead["/changes"] = [.refused(403, code, ["reason": orNull(reason)])]
      await home.keeper.awoke()
      await home.settle()
      try same(home.aside().short, ["Студія/new.txt": "new"], code)
      try same(home.mac.isKnown(domain), false, code)
      try check(home.note()?.contains(word) == true, "\(code) \(reason ?? ""): \(home.note() ?? "no note")")
    }
  }
  test("a pass that another one has replaced asks to sign in, and the folder stays") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    try home.put("new.txt", "new")
    // The server has given a new pass, and the page was closed before the app had it.
    home.space.instead["/changes"] = [.refused(403, "MOUNT_CLOSED", ["reason": "REPLACED"])]
    await home.keeper.awoke()
    await home.settle()
    try same(try await home.folder().connection, "sign-in")
    try same(home.aside(), [:])
    try check(home.mac.isKnown(domain))
    try check(await home.ask(.prepare).pass != nil, "and it can be asked for again")
    try same(await home.connect(), FolderReply())
    await home.settle()
    try same(try await home.folder().connection, "good")
  }
  test("a folder that cannot be put aside stays until it can") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("new.txt", "new")
    try home.block(true)
    try same(await home.ask(.turnOff) { $0.when = "aside" }, FolderReply())
    await home.later(300)
    try check(home.mac.isKnown(domain))
    try same(try await home.folder().phase, .leaving)
    try same(home.space.count("/unmount"), 0)
    try check(try home.cupboard.passes(domain)?.token() != nil)
    try same(await home.ask(.turnOff) { $0.when = "aside" }, FolderReply(), "pressed again")
    try same(await home.ask(.stay), FolderReply(error: .notFound))
    try home.block(false)
    await home.later(60)
    try same(home.aside().short, ["Студія/new.txt": "new"])
    try same(home.mac.isKnown(domain), false)
    try check(FolderKeeper.isRoom(FolderAside.Unfinished(isRoom: true)))
    try check(!FolderKeeper.isRoom(FolderAside.Unfinished(isRoom: false)))
  }
  test("the extension hears of the language that was chosen, and of each change once") { place in
    let home = Home(place)
    let group = place.file("group")
    // macOS makes the place that the two share, whether there is a folder or not.
    try FileManager.default.createDirectory(at: group, withIntermediateDirectories: true)
    await home.settle()
    try check(Speech(group: group) == nil, "nobody has asked for a folder")
    // Written before the system asks the extension anything.
    home.mac.early = 1
    _ = await home.ask(.prepare)
    _ = await home.connect()
    await home.keeper.tick()
    try same(Speech(group: group)?.language, "uk")
    await home.settle()
    try check(home.mac.isKnown(domain))
    let told = home.mac.count("signal \(domain)")
    func hears(_ number: Int, _ language: String, _ signals: Int? = nil, line: Int = #line) async throws {
      await home.settle()
      let speech = Speech(group: group)
      try same(speech?.number, number, "line \(line)")
      try same(speech?.language, language, "line \(line)")
      if let signals { try same(home.mac.count("signal \(domain)") - told, signals, "line \(line)") }
    }
    try await hears(1, "uk", 0)
    await home.keeper.speak(.en)
    try await hears(2, "en", 1)
    await home.keeper.speak(.en)
    try await hears(2, "en", 1)
    home.open(.en)
    try await hears(2, "en")
    // The tables of the extension are read the other way round now.
    home.open(.en, system: .uk)
    try await hears(3, "en")
    let speech = Speech(group: group)
    try same([InterfaceLanguage.en, .uk].map { speech?.isOther(than: $0) }, [false, true])
    try Data(#"{"version":1,"language":"pl","system":"uk","number":4}"#.utf8)
      .write(to: group.appendingPathComponent("language.json"))
    try same(Speech(group: group)?.isOther(than: .uk), false, "a language of a newer Soty")
    try Data(#"{"version":2,"language":"en","system":"uk","number":4}"#.utf8)
      .write(to: group.appendingPathComponent("language.json"))
    try check(Speech(group: group) == nil, "a file of a newer Soty")
    // Whatever stands there, the number grows.
    home.open(.uk)
    try await hears(5, "uk")
  }
  test("the tables of the extension are read in the first language of the person that they have") { _ in
    try same(
      [["uk-UA", "en"], ["ru-RU", "uk-UA", "en"], ["ru-RU", "en-GB", "uk"], ["pl-PL"], []].map(Speech.tables),
      [.uk, .uk, .en, .en, .en])
  }
  test("what the extension could not be told of the language is told later") { place in
    let home = Home(place)
    try await home.turnOn()
    let file = place.file("group/language.json")
    let locked = { try FileManager.default.setAttributes([.posixPermissions: $0], ofItemAtPath: file.path) }
    // It is there and cannot be read: what it says is not known, and it is not written over.
    try locked(0)
    await home.keeper.speak(.en)
    await home.settle()
    try locked(0o600)
    try same(Speech(group: place.file("group"))?.number, 1)
    await home.settle()
    let speech = Speech(group: place.file("group"))
    try same(speech?.language, "en")
    try same(speech?.number, 2)
  }
  test("another language that is chosen while a folder leaves changes the notice and not the names on the disk") { place in
    for isBegun in [true, false] {
      let home = try await thrown()
      try home.put("new.txt", "new")
      if isBegun {
        try home.block(true)
        _ = await home.ask(.signOut, anna, nil)
        await home.settle()
        try check(home.mac.isKnown(domain), "it had no place to leave to")
        try home.block(false)
        await home.keeper.speak(.en)
        await home.later(60)
      } else {
        await home.keeper.speak(.en)
        _ = await home.ask(.signOut, anna, nil)
        await home.settle()
      }
      try same(home.mac.isKnown(domain), false)
      let words = FolderWords(isBegun ? .uk : .en)
      let left = home.cupboard.left().map(\.folder)
      try same(left.count, 1)
      try same(left[0].deletingLastPathComponent().lastPathComponent, words.aside)
      try same(
        Set(try FileManager.default.contentsOfDirectory(atPath: left[0].path)),
        ["new.txt", words.thrown, words.noteName])
      let note = try String(contentsOf: left[0].appendingPathComponent(words.noteName), encoding: .utf8)
      try check(note.contains(isBegun ? "вийшли із Soty" : "signed out of Soty"), note)
      try check(note.contains(isBegun ? "У папці „З кошика“" : "“From the trash” has"), note)
      try same(FolderAside.count(in: left[0]), 2, "the note is not one of the files")
      try same(home.mac.notices.last?.body, FolderWords(.en).notSent(2, thrown: 1))
    }
  }
  test("Soty was ended in the middle of it, and goes on in the same place") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("new.txt", "new")
    home.mac.removeTrouble = Broken(description: "ended")
    _ = await home.ask(.turnOff) { $0.when = "aside" }
    await home.settle()
    try same(home.aside().short, ["Студія/new.txt": "new"])
    try check(home.mac.isKnown(domain))
    // The person has gone on working in it.
    try home.put("more.txt", "more")
    home.mac.removeTrouble = nil
    home.open()
    await home.later(3600)
    try same(home.aside().short, ["Студія/new.txt": "new", "Студія/more.txt": "more"])
    try same(Set(home.aside().keys.compactMap { $0.components(separatedBy: "/").first }).count, 1)
    try same(home.mac.isKnown(domain), false)
    try same(await home.keeper.board().folders, [])
  }
  test("a folder that waits goes when everything is sent, and stays when it is told to") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "new", name: "new.mp4", fraction: 0.5)]
    _ = await home.ask(.turnOff) { $0.when = "sent" }
    await home.later(60)
    try same(try await home.folder().phase, .waiting)
    _ = await home.ask(.stay)
    home.mac.pending[domain] = []
    await home.later(60)
    try same(try await home.folder().phase, .on)
    home.mac.pending[domain] = [.init(id: "new", name: "new.mp4")]
    _ = await home.ask(.turnOff) { $0.when = "sent" }
    try home.board().change { $0.problems = [.init(item: "big", name: "big.mp4", code: "TOO_LARGE", at: 0)] }
    home.mac.pending[domain] = []
    await home.settle()
    try same(try await home.folder().phase, .waiting, "one file has not been sent")
    try home.board().change { $0.problems = [] }
    await home.settle()
    try same(await home.keeper.board().folders, [])
    try same(home.aside(), [:])
    try same(home.note(), nil, "there is nothing to say")
  }
  test("a folder of the system that Soty knows nothing about is not simply taken away") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("new.txt", "new")
    try FileManager.default.removeItem(at: home.shelf())
    home.open()
    await home.settle()
    try same(home.mac.isKnown(domain), false)
    try same(home.aside().short, ["Soty/new.txt": "new"])
  }
  test("what is written down about a folder and cannot be read does not cost the folder") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    try home.put("new.txt", "new")
    home.mac.pending[domain] = [.init(id: "new", name: "new.txt")]
    let (record, all) = (home.shelf().appendingPathComponent("app.json"), home.shelf().deletingLastPathComponent())
    let good = try Data(contentsOf: record)
    func isClosed(_ isClosed: Bool) throws {
      try FileManager.default.setAttributes([.posixPermissions: isClosed ? 0 : 0o700], ofItemAtPath: all.path)
    }
    defer { try? isClosed(false) }
    let ways: [(name: String, spoil: () throws -> Void, mend: () throws -> Void)] = [
      ("Студія", { try Data("{}".utf8).write(to: record) }, { try good.write(to: record) }),
      ("Soty", { try isClosed(true) }, { try isClosed(false) }),
    ]
    for (name, spoil, mend) in ways {
      try spoil()
      home.open()
      await home.settle()
      await home.later(120)
      let folder = try await home.folder()
      try same([folder.name, folder.connection], [name, "update"])
      try same(folder.unsent, 1)
      try check(await home.ask(.limit) { $0.limit = "50" }.error != nil, "nothing is written over it")
      try mend()
      await home.settle()
      try same(try await home.folder().connection, "good")
      try same(try await home.folder().name, "Студія")
    }
    try same(home.mac.did.filter { $0.hasPrefix("add") || $0.hasPrefix("remove") }.count, 1)
    try same(home.aside(), [:])

    try Data("{}".utf8).write(to: record)
    home.open()
    try same(await home.ask(.signOut, anna, nil), FolderReply())
    await home.settle()
    try check(!home.mac.isKnown(domain), "the person has said so")
    try same(home.aside().short, ["Студія/new.txt": "new"])
  }
  test("a folder whose files cannot be read does not say that all is well") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "new", name: "new.txt")]
    let settings = home.shelf().appendingPathComponent("folder.json")
    let good = try Data(contentsOf: settings)
    // As a newer Soty has left them.
    try Data(#"{"version":2}"#.utf8).write(to: settings)
    home.open()
    await home.settle()
    try same(try await home.folder().connection, "update")
    try same(try await home.folder().unsent, 1)
    try good.write(to: settings)
    await home.settle()
    try same(try await home.folder().connection, "good")
    try same(home.mac.did.filter { $0.hasPrefix("add") || $0.hasPrefix("remove") }.count, 1)
  }
  test("a folder that the person has taken away in the settings is forgotten, but not at once") { place in
    let home = Home(place)
    try await home.turnOn()
    home.mac.lose(domain)
    await home.settle()
    try same(try await home.folder().phase, .on, "the system may only have lost sight of it")
    await home.later(60)
    try same(await home.keeper.board().folders, [])
    try same(home.space.count("/unmount"), 1)
    try same(FileManager.default.fileExists(atPath: home.shelf().path), false)
  }
  test("whatever takes a folder away, the last copies in its trash are put aside before it") { _ in
    let words = FolderWords(.uk)
    let others = ["another person", "without a connection", "shown the door on the way out"]
    let ways: [(name: String, isNew: Bool, go: (Home) async throws -> Void)] = [
      ("turned off", true, { home in _ = await home.ask(.turnOff) { $0.when = "aside" } }),
      ("signed out", true, { home in _ = await home.ask(.signOut, anna, nil) }),
      ("another person", true, { home in _ = await home.ask(.signedIn, boris, nil) }),
      ("without a connection", false, { home in
        home.space.lose = { _, _ in .request }
        _ = await home.ask(.signedIn, boris, nil)
      }),
      // The door is shut with this very answer, or it was before. Neither says what was erased since the last list.
      ("shown the door on the way out", false, { home in
        home.space.instead["/changes"] = [.refused(403, "RIGHT_LOST")]
        _ = await home.ask(.signedIn, boris, nil)
      }),
      ("the folders are switched off", false, { home in
        try home.board().change { $0.connection = .removed }
      })
    ]
    for way in ways {
      let home = try await thrown()
      var before: [String: String] = [:]
      home.mac.beforeRemoval = { _ in before = home.aside().short }
      try await way.go(home)
      await home.keeper.rest()
      await home.settle()
      // What Soty has in its trash can be erased there while nobody hears of it.
      let wanted = ["Студія/З кошика/gone.txt": "gone"]
        .merging(way.isNew ? [:] : ["Студія/З кошика/still.txt": "still"]) { $1 }
      try same(before, wanted, "\(way.name): not there before the folder went")
      try same(home.mac.isKnown(domain), false, way.name)
      let note = home.note() ?? "no note"
      try check(note.contains("„З кошика“") && !note.contains("не встигли надіслатися"), "\(way.name): \(note)")
      let notice = home.mac.notices.first { $0.id == "\(domain).leaving" }?.body
      let count = words.notSent(wanted.count, thrown: wanted.count)
      let said = others.contains(way.name) ? words.otherPerson(count) : count
      try same(notice, way.name == "turned off" ? nil : said, way.name)
      let board = await home.keeper.board()
      try same(board.aside, [.init(team: studio, person: anna, files: wanted.count)], way.name)
    }
  }
  test("a folder that has left because of another person is explained until its own person has read it") { place in
    let words = FolderWords(.uk)
    let home = Home(place)
    func gone() async -> [FolderBoard.Gone] { await home.keeper.board().gone }
    let word = FolderBoard.Gone(team: studio, person: anna, why: "other-person", safe: true)
    try await home.turnOn()
    try same(await home.ask(.signedIn, boris, nil), FolderReply())
    await home.settle()
    let notice = home.mac.notices.first { $0.id == "\(domain).leaving" }
    try same(notice?.title, "Студія")
    try same(notice?.body, words.otherPerson(words.allSafe))
    try same(notice?.click, .address(URL(string: "https://soty.test/team/\(studio)?spaceFolder=1")!))
    try same(await gone(), [word])
    home.open()
    try same(await gone(), [word], "Soty was started anew")
    try same(await home.ask(.closeGone, boris), FolderReply())
    try same(await home.ask(.closeGone, anna, archive), FolderReply())
    try same(await gone(), [word], "it is neither theirs nor of that space")
    try same(await home.ask(.closeGone), FolderReply())
    try same(await gone(), [])
    home.open()
    try same(await gone(), [], "read once is read")

    try await home.turnOn()
    // The word of the time before could not be taken away then.
    try home.cupboard.save([.init(team: studio, person: anna, why: .otherPerson, isSafe: false)])
    home.open()
    _ = await home.ask(.signedIn, boris, nil)
    await home.settle()
    try same(await gone(), [word], "one word, however often")
    try await home.turnOn()
    try same(await gone(), [], "the folder is back")
  }
  test("the word about another person does not call safe what was not sent") { _ in
    let words = FolderWords(.uk)
    func kept(_ home: Home) throws {
      home.mac.set(domain, isEnabled: false)
      home.mac.kept = home.place.file("Kept")
      try FileManager.default.createDirectory(at: home.place.file("Kept"), withIntermediateDirectories: true)
    }
    let ways: [(name: String, body: String, go: (Home) throws -> Void)] = [
      ("put aside", words.otherPerson(words.notSent(1)), { home in try home.put("new.txt", "new") }),
      ("kept by the system", words.otherPerson(words.keptBySystem), kept),
      ("kept by the system, with no room for a note", words.otherPerson(words.keptBySystem), { home in
        try kept(home)
        try home.block(true)
      }),
      ("the space went back to a copy", words.otherPerson(nil), { home in home.space.epoch = otherEpoch }),
      ("taken away in the settings of the Mac", words.otherPerson(nil), { home in
        try home.put("new.txt", "new")
        home.mac.lose(domain)
      })
    ]
    for way in ways {
      let home = Home(try Place())
      try await home.turnOn()
      try way.go(home)
      _ = await home.ask(.signedIn, boris, nil)
      await home.settle()
      let told = home.mac.notices.filter { $0.id == "\(domain).leaving" }
      try same(told.map(\.body), [way.body], way.name)
      try check(!way.body.contains(words.allSafe), way.name)
      let gone = await home.keeper.board().gone
      try same(gone, [.init(team: studio, person: anna, why: "other-person", safe: false)], way.name)
    }
  }
  test("a folder that its own person has sent away, or that never came, is not explained by another person") { _ in
    let ways: [(name: String, go: (Home) async throws -> Void)] = [
      ("turned off", { home in _ = await home.ask(.turnOff) { $0.when = "aside" } }),
      ("signed out", { home in _ = await home.ask(.signOut, anna, nil) }),
      ("the folders are switched off", { home in try home.board().change { $0.connection = .removed } })
    ]
    for way in ways {
      let home = Home(try Place())
      try await home.turnOn()
      home.mac.removeTrouble = Broken(description: "busy")
      try await way.go(home)
      await home.settle()
      try same(try await home.folder().phase, .leaving, way.name)
      try same(try await home.folder().why, nil, way.name)
      home.mac.removeTrouble = nil
      await home.later(60)
      try same(await home.keeper.board(), FolderBoard(), way.name)
      try same(home.mac.notices, [], way.name)
    }
    let home = Home(try Place())
    home.mac.addTrouble = Broken(description: "not yet")
    _ = await home.ask(.prepare)
    _ = await home.connect()
    _ = await home.ask(.signedIn, boris, nil)
    await home.settle()
    try same(await home.keeper.board().gone, [], "it never came")
    try same(home.mac.notices, [])
  }
  test("a folder on its way out says that it goes because of another person") { place in
    let home = Home(place)
    try await home.turnOn()
    try same(try await home.folder().why, nil)
    home.mac.removeTrouble = Broken(description: "busy")
    _ = await home.ask(.signedIn, boris, nil)
    await home.settle()
    try same(try await home.folder().phase, .leaving)
    try same(try await home.folder().why, "other-person")
    try same(await home.keeper.board().gone, [], "it is still here")
  }
  test("last copies that Soty may not read are kept by the system, with all the rest") { _ in
    // The folder is off in the settings, or its trash is closed.
    for isOff in [true, false] {
      for isLast in [true, false] {
        let name = "off: \(isOff), last: \(isLast)"
        let home = try await thrown()
        try home.put("new.txt", "new")
        let kept = home.place.file("Kept")
        home.mac.kept = kept
        let trash = home.mac.folder(domain).appendingPathComponent(".Trash")
        if !isLast { try home.outbox().database.run("delete from stays where item = 'gone.txt'") }
        if isOff { home.mac.set(domain, isEnabled: false) }
        if !isOff { try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: trash.path) }
        _ = await home.ask(.signOut, anna, nil)
        await home.settle()
        let lies = kept.appendingPathComponent(".Trash")
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: lies.path)
        try same(home.mac.isKnown(domain), false, name)
        let last = try? String(contentsOf: lies.appendingPathComponent("gone.txt"), encoding: .utf8)
        try same(last, isLast ? "gone" : nil, name)
        try same(home.aside().short, isOff ? [:] : ["Студія/new.txt": "new"], name)
        if !isLast { continue }
        let note = home.note() ?? "no note"
        try check(note.contains(kept.path) && note.contains("У кошику могли бути"), "\(name): \(note)")
        let notice = home.mac.notices.first { $0.id == "\(domain).leaving" }
        try same(notice?.body, isOff ? FolderWords(.uk).allKeptBySystem(false) : FolderWords(.uk).notSent(1), name)
      }
    }
  }
  test("what the system has laid aside by itself is told about") { place in
    let home = Home(place)
    try await home.turnOn()
    home.mac.set(domain, isEnabled: false)
    let kept = place.file("Kept")
    home.mac.kept = kept
    try FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
    _ = await home.ask(.signOut, anna, nil)
    await home.settle()
    let notice = home.mac.notices.first { $0.id == "\(domain).leaving" }
    try same(notice?.click, .folder(kept))
    try same(notice?.body, FolderWords(.uk).keptBySystem)
    try check(home.note()?.contains(kept.path) == true)
    try same(home.mac.isKnown(domain), false)
    try same(try FileManager.default.contentsOfDirectory(atPath: kept.path), [], "what was sent")
  }
  test("a place that the system names and has laid nothing at is not told about") { _ in
    for isOn in [true, false] {
      let home = Home(try Place())
      try await home.turnOn()
      if !isOn { home.mac.set(domain, isEnabled: false) }
      home.mac.kept = home.place.file("Kept")
      _ = await home.ask(.signOut, anna, nil)
      await home.settle()
      try same(home.mac.isKnown(domain), false)
      try same(home.mac.notices.first { $0.id == "\(domain).leaving" }, nil, "on: \(isOn)")
      try same(home.note(), nil, "on: \(isOn)")
    }
  }
  test("a place that Soty may not look at is told about, for there may be files") { place in
    let home = Home(place)
    try await home.turnOn()
    let closed = place.file("Closed")
    try FileManager.default.createDirectory(at: closed, withIntermediateDirectories: true)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: closed.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: closed.path) }
    let kept = closed.appendingPathComponent("Kept")
    home.mac.kept = kept
    _ = await home.ask(.signOut, anna, nil)
    await home.settle()
    try same(home.mac.notices.first { $0.id == "\(domain).leaving" }?.click, .folder(kept))
    try check(home.note()?.contains(kept.path) == true, home.note() ?? "no note")
  }
  test("a folder that is off in the settings, of a space that went back to a copy, is kept whole by the system") { _ in
    let home = try await sent()
    home.mac.set(domain, isEnabled: false)
    let kept = home.place.file("Kept")
    home.mac.kept = kept
    home.space.epoch = otherEpoch
    home.space.erase("new.txt")
    await home.keeper.awoke()
    await home.settle(8)
    try same(home.mac.count("remove \(domain)"), 1)
    for text in ["old", "new"] {
      try same(try? String(contentsOf: kept.appendingPathComponent("\(text).txt"), encoding: .utf8), text)
    }
    try same(home.aside(), [:], "it cannot be read")
    let notice = home.mac.notices.first { $0.id == "\(domain).leaving" }
    try same(notice?.click, .folder(kept))
    try same(notice?.body, FolderWords(.uk).allKeptBySystem(true))
    let note = home.note() ?? "no note"
    try check(note.contains(kept.path) && note.contains("відновили з копії"), note)
    try check(!note.contains("Тут лежить"), note)
    try same(home.mac.count("add Студія"), 2)
  }
  test("a space with a new history gets a new folder with the same pass") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    try home.put("new.txt", "new")
    let pass = try home.cupboard.passes(domain)?.token()
    try home.board().change { $0.connection = .otherHistory }
    await home.settle(8)
    try same(home.aside().short, ["Студія/new.txt": "new"])
    try same(home.mac.count("add Студія"), 2)
    try same(try await home.folder().phase, .on)
    try same(try home.cupboard.passes(domain)?.token(), pass)
    try same(home.space.count("/unmount"), 0)
  }
  test("a space that went back to a copy: what was sent after the copy is put aside too") { _ in
    let calm = try await sent()
    _ = await calm.ask(.turnOff) { $0.when = "aside" }
    await calm.settle()
    try same(calm.aside(), [:], "the space has them")

    let home = try await sent()
    home.space.epoch = otherEpoch
    home.space.erase("new.txt")
    await home.keeper.awoke()
    await home.settle(8)
    try same(home.aside().short, both)
    try check(home.note()?.contains("що вже надіслалося") == true, home.note() ?? "no note")
    try same(home.mac.notices.last?.body, FolderWords(.uk).laidAside(2))
    try same(home.mac.count("add Студія"), 2)
    try same(try await home.folder().phase, .on)

    // The extension has heard it, and the person turns the folder off before the app has looked.
    let other = try await sent()
    try other.board().change { $0.connection = .otherHistory }
    other.space.lose = { _, _ in .request }
    _ = await other.ask(.turnOff) { $0.when = "aside" }
    await other.settle()
    try same(other.aside().short, both)

    // Nobody on this Mac has heard it yet.
    let deaf = try await sent()
    deaf.space.epoch = otherEpoch
    _ = await deaf.ask(.signOut, anna, nil)
    await deaf.settle()
    try same(deaf.aside().short, both)
    try same(deaf.mac.isKnown(domain), false)
  }
  test("a space that went back to a copy closes the folder: all is put aside, and no new folder comes") { _ in
    let ways: [(code: String, reason: String?)] = [
      ("FOLDER_OFF", nil), ("RIGHT_LOST", nil), ("MOUNT_CLOSED", "FOLDER_OFF"), ("MOUNT_CLOSED", "RIGHT_LOST"),
      ("MOUNT_CLOSED", "SIGNED_OUT"), ("MOUNT_CLOSED", "UNMOUNTED")
    ]
    for (code, reason) in ways {
      let home = try await sent()
      home.space.instead["/changes"] = [.refused(403, code, ["reason": orNull(reason), "epoch": otherEpoch])]
      await home.keeper.awoke()
      await home.settle(8)
      let way = "\(code) \(reason ?? "")"
      try same(home.aside().short, both, way)
      let note = home.note() ?? "no note"
      try check(note.contains("що вже надіслалося") && note.contains("відновили з копії"), "\(way): \(note)")
      try same(home.mac.notices.last?.body, FolderWords(.uk).laidAside(2), way)
      try same(home.mac.isKnown(domain), false, way)
      try same(home.mac.count("add Студія"), 1, way)
      try same(home.space.count("/unmount"), 1, way)
      try same(await home.keeper.board().folders, [], way)
    }
  }
  test("a folder that is closed in the same history believes its list") { _ in
    // An older server names none.
    let named: [Fields] = [["epoch": epoch], [:]]
    for details in named {
      let home = try await sent()
      home.space.instead["/changes"] = [.refused(403, "FOLDER_OFF", details)]
      await home.keeper.awoke()
      await home.settle()
      try same(home.mac.isKnown(domain), false)
      try same(home.aside(), [:], "the space has them")
    }
  }
  test("whoever hears that the folder is closed hears which history the space has") { _ in
    // The extension, and the app is told nothing by the server.
    let home = try await sent()
    guard let passes = home.cupboard.passes(domain) else { throw Broken(description: "no pass") }
    let client = SpaceFolderClient(base: FakeServer.base, passes: passes, hostHash: host, transport: home.space)
    let inside = try SpaceFolder(folder: home.shelf(), client: client)
    home.space.instead["/changes"] = [.refused(403, "RIGHT_LOST", ["epoch": otherEpoch])]
    _ = try? await inside.refresh()
    home.space.lose = { _, _ in .request }
    await home.settle()
    try same(home.aside().short, both)
    try same(home.mac.isKnown(domain), false)

    // The app, while the person takes the folder away. Of a pass that was replaced the server says no more than this.
    for reason in ["SIGNED_OUT", "REPLACED"] {
      let deaf = try await sent()
      deaf.space.instead["/changes"] = [.refused(403, "MOUNT_CLOSED", ["reason": reason, "epoch": otherEpoch])]
      _ = await deaf.ask(.turnOff) { $0.when = "aside" }
      await deaf.settle()
      try same(deaf.aside().short, both, reason)
      try same(deaf.mac.isKnown(domain), false, reason)
    }

    // Off in the settings of the Mac, it cannot be read.
    let off = try await sent()
    let kept = off.place.file("Kept")
    off.mac.kept = kept
    off.mac.set(domain, isEnabled: false)
    off.space.instead["/changes"] = [.refused(403, "FOLDER_OFF", ["epoch": otherEpoch])]
    await off.keeper.awoke()
    await off.settle()
    try check(FileManager.default.fileExists(atPath: kept.appendingPathComponent("new.txt").path))
    try check(off.note()?.contains(kept.path) == true, off.note() ?? "no note")
  }
  test("Soty was ended while it put aside a folder of another history, and does not believe the list after it") { _ in
    let home = try await sent()
    home.space.instead["/changes"] = [.refused(403, "FOLDER_OFF", ["epoch": otherEpoch])]
    try home.block(true)
    await home.keeper.awoke()
    await home.settle()
    try same(try await home.folder().phase, .leaving)
    // Half of the folder is gone with the app, and the server is silent.
    home.space.lose = { _, _ in .request }
    try FileManager.default.removeItem(at: home.shelf().appendingPathComponent("board"))
    home.open()
    try home.block(false)
    await home.later(60)
    try same(home.aside().short, both)
    try check(home.note()?.contains("відновили з копії") == true, home.note() ?? "no note")
    try same(home.mac.isKnown(domain), false)
    try same(await home.keeper.board().folders, [])
  }
  test("a folder that an older Soty has begun to take away goes to its end") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("new.txt", "new")
    try home.block(true)
    _ = await home.ask(.turnOff) { $0.when = "aside" }
    await home.settle()
    let file = home.shelf().appendingPathComponent("app.json")
    var record = fields(try Data(contentsOf: file))
    guard var leaving = record["leaving"] as? Fields else { throw Broken(description: "it does not go") }
    leaving["hasOtherHistory"] = nil
    record["leaving"] = leaving
    try JSONSerialization.data(withJSONObject: record).write(to: file)
    home.open()
    try home.block(false)
    await home.later(60)
    try same(home.aside().short, ["Студія/new.txt": "new"])
    try same(home.mac.isKnown(domain), false)
    try same(await home.keeper.board().folders, [])
  }
}

// Day by day -------------------------------------------------------------------------------------------

/// A question about the files of the space, and `before` of them were in the trash of Soty before there were enough to
/// ask about.
private struct Asked {
  let ids: [String]
  let deletions: Deletions
  let group: String
  private let gone: ArraySlice<String>
  private let mirror: Mirror

  init(_ home: Home, before: Int, of all: Int) async throws {
    let (shelf, ids) = (home.shelf(), (0..<all).map { "f\($0)" })
    let mirror = try Mirror(folder: shelf)
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: mirror)
    func delete(_ some: ArraySlice<String>) throws -> (group: String, stage: Deletions.Stage) {
      try deletions.add(some.map { Vanished(id: $0, seen: 1, baseContentV: nil) }, now: home.clock.now)
      home.clock.now.addTimeInterval(Deletions.quiet)
      return try deletions.decide(now: home.clock.now).last!
    }
    (self.ids, self.deletions, self.mirror, gone) = (ids, deletions, mirror, ids[..<before])
    try deletions.finish(try delete(ids[..<before]).group, now: home.clock.now)
    try Self.hear("trashed", gone, mirror)
    let question = try delete(ids[before...])
    group = question.group
    try same(question.stage, .ask(files: all, gone: before))
    await home.later(FolderKeeper.late + FolderKeeper.looking)
  }

  /// What the space says of those that went first.
  func hear(_ state: String) throws { try Self.hear(state, gone, mirror) }
  private static func hear(_ state: String, _ ids: ArraySlice<String>, _ mirror: Mirror) throws {
    let cursor = try mirror.cursor!
    let items = try rows(ids.map { row($0, seq: cursor + 1, state: state) })
    try same(try mirror.apply(epoch: epoch, prev: cursor, seq: cursor + 1, items: items), .applied)
  }
}

/// The one in the extension.
private func core(_ home: Home) throws -> SpaceFolder {
  guard let passes = home.cupboard.passes(domain) else { throw Broken(description: "no pass") }
  let client = SpaceFolderClient(base: FakeServer.base, passes: passes, hostHash: host, transport: home.space)
  var world = SpaceFolder.World()
  world.clock = { home.clock.now }
  return try SpaceFolder(folder: home.shelf(), client: client, world: world)
}

private func livingTests() {
  test("the extension is started when its time has come") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func signals() -> Int { home.mac.count("signal \(domain)") }
    let before = signals()
    try home.board().change { $0.wake = home.clock.now.timeIntervalSince1970 + 100 }
    await home.later(110)
    try same(signals(), before, "the extension may still do it by itself")
    await home.later(30)
    try same(signals(), before + 1)
    await home.later(1)
    try same(signals(), before + 1)
  }
  test("when the connection is there again, the system hears it once") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func eased() -> Int { home.mac.count("resolved offline") }
    func signals() -> Int { home.mac.count("signal \(domain)") }
    try same(eased(), 0, "nothing was broken")
    // Shorter than the app looks.
    let core = try core(home)
    home.space.lose = { _, _ in .request }
    _ = try? await core.refresh()
    try check(try home.board().state().easeAt != nil)
    home.space.lose = { _, _ in nil }
    _ = try await core.refresh()
    let before = signals()
    await home.later(2)
    try same(eased(), 1)
    try same(signals(), before + 1)
    try same(try home.board().state().easeAt, nil)
    // The network is gone, or the server is there and has closed the folder for a while.
    for (count, isClosed) in [(1, false), (2, true)] {
      await home.later(3600)
      try same(eased(), count)
      if isClosed { home.space.instead["/changes"] = [.refused(409, "SPACE_BLOCKED")] }
      home.space.lose = { _, _ in isClosed ? nil : .request }
      _ = try? await core.refresh()
      home.space.lose = { _, _ in nil }
      try same(try home.board().state().connection, isClosed ? .hold : .offline)
      // The system does not start the extension again: the app asks.
      await home.later(2)
      try same(eased(), count)
      await home.later(61)
      await home.later(2)
      try same(try home.board().state().connection, .good)
      try same(eased(), count + 1)
    }
  }
  test("what the system did not hear is said once more, and what is to come waits for its time") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func eased() -> Int { home.mac.count("resolved offline") }
    home.mac.isDeaf = true
    try home.board().change { $0.easeAt = home.clock.now.timeIntervalSince1970 }
    await home.later(2)
    try same(eased(), 1)
    try check(try home.board().state().easeAt != nil)
    home.mac.isDeaf = false
    await home.later(11)
    try same(eased(), 2)
    try same(try home.board().state().easeAt, nil)
    await home.later(3600)
    try home.board().change { $0.easeAt = home.clock.now.timeIntervalSince1970 + 40 }
    await home.later(30)
    try same(eased(), 2)
    await home.later(12)
    try same(eased(), 3)
    // The system asks before the call is over, and the time of another file has not come yet.
    await home.later(3600)
    let board = try home.board()
    let next = home.clock.now.timeIntervalSince1970 + 60
    home.mac.whileResolving = { try? board.change { $0.easeAt = min($0.easeAt ?? next, next) } }
    try board.change { $0.easeAt = home.clock.now.timeIntervalSince1970 }
    await home.later(2)
    try same(eased(), 4)
    try same(try board.state().easeAt, next)
  }
  test("while the server is still down, or nobody is signed in, the system is left alone") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func eased() -> Int { home.mac.count("resolved offline") }
    home.space.lose = { _, _ in .request }
    _ = try? await core(home).refresh()
    for _ in 0..<20 { await home.later(61) }
    try same(eased(), 0)
    // The network is there, and the pass is over.
    try home.board().change { $0.connection = .signIn }
    await home.later(2)
    try same(eased(), 0)
    home.space.lose = { _, _ in nil }
    _ = await home.ask(.prepare)
    try same(await home.connect(), FolderReply())
    await home.settle()
    try same(eased(), 1)
  }
  test("a connection that breaks again and again is told of less and less often") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func eased() -> Int { home.mac.count("resolved offline") }
    func breaks() throws {
      try home.board().change { ($0.connection, $0.easeAt) = (.good, home.clock.now.timeIntervalSince1970) }
    }
    var times: [Int] = []
    for second in 0..<1300 {
      try breaks()
      let before = eased()
      await home.later(1, 1)
      if eased() > before { times.append(second) }
    }
    try same(times, [0, 5, 15, 35, 75, 155, 315, 635, 1235])
    try check(try home.board().state().easeAt != nil, "it is told of when the pause is over")
    await home.later(600)
    try same(eased(), 10)
    // After a long silence it is as it was at first.
    await home.later(1201)
    try breaks()
    await home.later(1)
    try breaks()
    await home.later(5)
    try same(eased(), 12)
  }
  test("the files are offered again when they look another way, and not for every new Soty") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    func offers() -> Int { home.mac.count("offer \(domain)") }
    home.open()
    await home.settle()
    try same(offers(), 0)
    home.open(form: Face.form + 1)
    await home.settle()
    try same(offers(), 1)
    home.open(form: Face.form + 1)
    await home.settle()
    try same(offers(), 1)
  }
  test("a folder that is switched off is offered again when it is on") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    home.mac.set(domain, isEnabled: false)
    home.open(form: Face.form + 1)
    await home.settle()
    try same(home.mac.count("offer \(domain)"), 0)
    home.mac.set(domain, isEnabled: true)
    await home.settle()
    try same(home.mac.count("offer \(domain)"), 1)
  }
  test("a full disk does not have the files offered again and again") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    let record = home.shelf().appendingPathComponent("app.json")
    func isFixed(_ isFixed: Bool) throws {
      try FileManager.default.setAttributes([.immutable: isFixed], ofItemAtPath: record.path)
    }
    defer { try? isFixed(false) }
    try isFixed(true)
    home.open(form: Face.form + 1)
    await home.settle()
    await home.later(10)
    await home.settle()
    try same(home.mac.count("offer \(domain)"), 1)
    // The next start does what this one could not write down.
    try isFixed(false)
    home.open(form: Face.form + 1)
    await home.settle()
    try same(home.mac.count("offer \(domain)"), 2)
  }
  test("what is decided while the server is being asked stays decided") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    let before = home.space.count("/changes")
    home.space.meanwhile = { asked in
      if asked.path == "/changes" { _ = await home.ask(.limit) { $0.limit = "50" } }
    }
    await home.keeper.awoke()
    await home.settle()
    home.space.meanwhile = { _ in }
    try same(home.space.count("/changes"), before + 1)
    try same(try await home.folder().storage.limit, "50")
  }
  test("what the extension wants opened is opened only in the space itself") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.board().open(URL(string: "\(site)?item=a")!, now: home.clock.now)
    await home.settle()
    try same(home.mac.count("open \(site)?item=a"), 1)
    try home.board().open(URL(string: "https://evil.test/")!, now: home.clock.now)
    await home.settle()
    try same(home.mac.did.filter { $0.hasPrefix("open") }.count, 1)
  }
  test("a file of a catalogue opens its page, and only in a space that has its folder here") { place in
    let home = Home(place)
    try await home.turnOn()
    await home.keeper.openCatalog(CatalogFile.content("a", site: URL(string: site)))
    try same(home.mac.count("open \(CatalogFile.address("a", site: URL(string: site)))"), 1)
    for text in ["https://evil.test/", "\(site)0?updater=1&catalog=a", "file:///Applications", "", "два слова"] {
      await home.keeper.openCatalog(Data(text.utf8))
    }
    try same(home.mac.did.filter { $0.hasPrefix("open") }.count, 1)
  }
  test("each thing is told once, and a deletion can be called back from its notice") { place in
    let home = Home(place)
    try await home.turnOn()
    let gone = Deletions.Gone(group: "g", at: start.timeIntervalSince1970, all: 9, files: ["x": 1])
    try home.outbox().remember(gone)
    try home.board().add(.launched, .init(item: "x", name: "x.mp4", reason: .launched(["Осінь"]), group: "g"))
    try home.board().add(.returned, .init(item: "y", name: "y.mp4", reason: .noRight))
    try home.board().change {
      $0.questions = [.init(group: "q", files: 40, gone: 0, until: nil, folder: "Старе", catalogs: 0)]
      $0.left = [.init(group: "l", files: 2, until: start.timeIntervalSince1970)]
    }
    await home.settle()
    home.open()
    await home.settle()
    let notices = home.mac.notices
    try same(
      notices.map(\.id).sorted(), ["launched", "left", "question", "returned"].map { "\(domain).\($0)" })
    try check(notices.allSatisfy { $0.click == .address(URL(string: window)!) })
    let launched = notices.first { $0.id.hasSuffix("launched") }
    try same(launched?.button?.click, .bringBack(domain: domain, group: "g"))
    try same(try home.outbox().wantedBack(), [])
    let before = home.mac.count("signal \(domain)")
    await home.keeper.pressed(launched!.button!.click)
    await home.keeper.rest()
    try same(try home.outbox().wantedBack().map(\.group), ["g"])
    try same(home.mac.count("signal \(domain)"), before + 1)
    try home.board().add(.returned, .init(item: "z", name: "z.mp4", reason: .noRight))
    await home.settle()
    try same(home.mac.notices.count, 5)
    try same(home.mac.notices.last?.title, "2 файли")
  }
  test("a file that has never been sent is named on its way, with how far it is") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.put("a.mp4", "x")
    _ = try home.outbox().newFile(
      "t1", in: "root", named: "a.mp4", content: place.content("x"), savedAt: "", epoch: epoch, now: home.clock.now)
    home.mac.part = 0.25
    await home.later(60)
    let folder = try await home.folder()
    try same(folder.files, [.init(id: "t1", name: "a.mp4", fraction: 0.25, problem: nil)])
    try check(home.mac.count("awake") > 0, "the Mac does not fall asleep over it")
    try same(folder.unsent, 1)
    try home.outbox().done(Outbox.creation("t1"), item: nil, now: home.clock.now)
    try home.board().change { $0.waiting = 0 }
    await home.settle()
    try same(try await home.folder().files, [], "it has been sent, and it is said at once")
  }
  test("a catalogue on its way is named as in Soty") { place in
    let home = Home(place, [row("c", "catalog", name: "C")])
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "c", name: "C.sotycatalog")]
    await home.later(60)
    try same(try await home.folder().files.map(\.name), ["C"])
  }
  test("what a question is about is not on its way") { place in
    let home = Home(place, files(60))
    try await home.turnOn()
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    try deletions.add((0..<60).map { Vanished(id: "f\($0)", seen: 1, baseContentV: nil) }, now: home.clock.now)
    home.mac.pending[domain] = (0..<60).map { .init(id: "f\($0)", name: "f\($0)") }
    try home.board().change {
      $0.questions = [.init(group: "q", files: 60, gone: 0, until: nil, folder: nil, catalogs: 0)]
    }
    await home.later(60)
    let folder = try await home.folder()
    try same(folder.unsent, 0)
    try same(folder.files, [])
  }
  test("what is deleted is not on its way before there is a question, and neither is what was put back") { place in
    let home = Home(place, files(60))
    try await home.turnOn()
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    let ids = (0..<60).map { "f\($0)" }
    try deletions.add(ids.map { Vanished(id: $0, seen: 1, baseContentV: nil) }, now: home.clock.now)
    home.mac.pending[domain] = ids.map { .init(id: $0, name: $0) }
    await home.later(60)
    try same(try await home.folder().files, [], "nobody has been asked yet")
    try same(try await home.folder().unsent, 0)
    try deletions.returned(Set(ids))
    await home.later(FolderKeeper.looking)
    try same(try await home.folder().files, [], "the system has not looked again")
    try same(try await home.folder().unsent, 0)
    await home.later(FolderKeeper.late + FolderKeeper.looking)
    try same(try await home.folder().unsent, 60, "it still says so: then it is so")
  }
  test("what comes back from the trash of Soty with an answer is not on its way") { place in
    let home = Home(place, files(60))
    try await home.turnOn()
    let asked = try await Asked(home, before: 18, of: 60)
    _ = try asked.deletions.answer(.putBack, to: asked.group, shown: 60, now: home.clock.now)
    try asked.deletions.finish(asked.group, now: home.clock.now)
    try asked.hear("active")
    home.mac.pending[domain] = asked.ids.map { .init(id: $0, name: $0) }
    await home.later(FolderKeeper.looking)
    try same(try await home.folder().unsent, 0, "the system has not looked again")
    await home.later(FolderKeeper.late + FolderKeeper.looking)
    try same(try await home.folder().unsent, 60, "it still says so: then it is so")
  }
  test("what somebody brought back in Soty is on its way though the question stands") { place in
    let home = Home(place, files(60))
    try await home.turnOn()
    let asked = try await Asked(home, before: 18, of: 60)
    home.mac.pending[domain] = asked.ids.map { .init(id: $0, name: $0) }
    await home.later(FolderKeeper.looking)
    try same(try await home.folder().unsent, 0)
    try asked.hear("active")
    await home.later(FolderKeeper.looking)
    await home.later(FolderKeeper.late + FolderKeeper.looking)
    try same(try await home.folder().unsent, 18)
  }
  test("the page hears whether the network is gone or the server is not well") { place in
    let home = Home(place, files(1))
    try await home.turnOn()
    func down(_ connection: Board.Connection, _ isDown: Bool?) async throws -> Bool {
      try home.board().change { ($0.connection, $0.isDown) = (connection, isDown) }
      await home.settle()
      return try await home.folder().down
    }
    try same(try await down(.offline, true), true)
    try same(try await down(.offline, nil), false)
    try same(try await down(.hold, true), false, "the plan is what stands in the way")
  }
  test("what was written into a file that is put back is on its way at once") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    let shelf = home.shelf()
    let mirror = try Mirror(folder: shelf)
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: mirror)
    try deletions.add(["f0", "f1"].map { Vanished(id: $0, seen: 1, baseContentV: nil) }, now: home.clock.now)
    home.mac.pending[domain] = ["f0", "f1"].map { .init(id: $0, name: $0) }
    await home.later(FolderKeeper.looking)
    try same(try await home.folder().files, [])
    try deletions.returned(["f0", "f1"])
    _ = try Outbox(folder: shelf).newVersion(
      of: mirror.item("f0")!, in: "root", content: try place.content("new"), savedAt: "2027-01-15T10:00:00",
      epoch: epoch, now: home.clock.now)
    await home.later(FolderKeeper.looking)
    try same(try await home.folder().files.map(\.id), ["f0"])
  }
  test("what is written into a file after it was put back is on its way at once too") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    let shelf = home.shelf()
    let mirror = try Mirror(folder: shelf)
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: mirror)
    try deletions.add(["f0", "f1"].map { Vanished(id: $0, seen: 1, baseContentV: nil) }, now: home.clock.now)
    home.mac.pending[domain] = ["f0", "f1", "f2"].map { .init(id: $0, name: $0) }
    await home.later(FolderKeeper.looking)
    try deletions.returned(["f0"])
    // Another number of files that wait, and so the queue is looked at before its time.
    func write(_ id: String) throws {
      _ = try Outbox(folder: shelf).newVersion(
        of: mirror.item(id)!, in: "root", content: try place.content("new"), savedAt: "2027-01-15T10:00:00",
        epoch: epoch, now: home.clock.now)
    }
    try write("f2")
    await home.later(1)
    try same(try await home.folder().files.map(\.id), ["f2"])
    try deletions.returned(["f1"])
    try write("f0")
    await home.later(1)
    try same(try await home.folder().files.map(\.id).sorted(), ["f0", "f2"], "f1 lies there as it was")
  }
  test("the system is asked once to hand over what the space has refused") { place in
    let home = Home(place, files(3))
    try await home.turnOn()
    let outbox = try Outbox(folder: home.shelf())
    for id in ["f0", "f1"] { try outbox.fallsBehind(id) }
    home.mac.distant = ["f1"]
    await home.later(1)
    await home.later(FolderKeeper.looking)
    try same(home.mac.count("hand over f0"), 1)
    try same(home.mac.count("hand over f1"), 1)
    try same(try outbox.behind(), ["f0"], "of the other there is nothing left to send")
    // Sent, and refused another time.
    try outbox.catchesUp("f0")
    await home.later(1)
    try outbox.fallsBehind("f0")
    await home.later(1)
    try same(home.mac.count("hand over f0"), 2)
  }
  test("what a question is about leaves the window at once") { place in
    let home = Home(place, [row("d", "folder")] + files(60, in: "d"))
    try await home.turnOn()
    home.mac.pending[domain] = (0..<60).map { .init(id: "f\($0)", name: "f\($0)", parent: "d") }
    await home.later(60)
    try same(try await home.folder().files.count, 50)
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    try deletions.add([Vanished(id: "d", seen: 1, baseContentV: nil)], now: home.clock.now)
    try home.board().change {
      $0.questions = [.init(group: "q", files: 60, gone: 0, until: nil, folder: "d", catalogs: 0)]
    }
    await home.settle()
    try same(try await home.folder().files, [])
  }
  test("a file that was taken out of a deleted folder stays in the window") { place in
    let home = Home(place, [row("d", "folder"), row("e", "folder")] + files(9, in: "d"))
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "f0", name: "f0", parent: "e"), .init(id: "f1", name: "f1", parent: "d")]
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    try deletions.add([Vanished(id: "d", seen: 1, baseContentV: nil)], now: home.clock.now)
    try home.board().change {
      $0.questions = [.init(group: "q", files: 9, gone: 0, until: nil, folder: "d", catalogs: 0)]
    }
    await home.later(60)
    try same(try await home.folder().files.map(\.id), ["f0"])
  }
  test("the files of a folder that was taken out of a deleted one stay in the window") { place in
    let home = Home(place, [row("d", "folder"), row("e", "folder"), row("s", in: "d", "folder"), row("f", in: "s")])
    try await home.turnOn()
    home.mac.pending[domain] = [
      .init(id: "f", name: "f", parent: "s"), .init(id: "s", name: "s", parent: "e", isFolder: true)
    ]
    let shelf = home.shelf()
    let deletions = try Deletions(folder: shelf.appendingPathComponent("deletions"), mirror: Mirror(folder: shelf))
    try deletions.add([Vanished(id: "d", seen: 1, baseContentV: nil)], now: home.clock.now)
    try home.board().change {
      $0.questions = [.init(group: "q", files: 1, gone: 0, until: nil, folder: "d", catalogs: 0)]
    }
    await home.later(60)
    try same(try await home.folder().files.map(\.id), ["f"])
  }
  test("one file shows how far it is, and not that of the files before it") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    home.mac.pending[domain] = [.init(id: "a", name: "a")]
    for (part, shown) in [(0.4, 0.4), (0, nil), (1, nil)] as [(Double, Double?)] {
      home.mac.part = part
      await home.later(60)
      try same(try await home.folder().files.map(\.fraction), [shown])
    }
  }
  test("the page sees the files that are not sent, those with a problem first") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    var pending = [MacFile(id: "folder", name: "Нова", isFolder: true), MacFile(id: "big", name: "big.mp4")]
    for n in 0..<60 { pending.append(MacFile(id: "f\(n)", name: "\(n).mp4", fraction: n == 0 ? 1.5 : nil)) }
    home.mac.pending[domain] = pending
    try home.board().change { $0.problems = [.init(item: "big", name: "big.mp4", code: "TOO_LARGE", at: 0)] }
    await home.settle()
    let folder = try await home.folder()
    try same(folder.unsent, 61)
    try same(folder.files.count, 50)
    try same(folder.files[0], .init(id: "big", name: "big.mp4", fraction: nil, problem: "TOO_LARGE"))
    try same(folder.files[1].fraction, 1)
    try check(home.mac.count("awake") > 0)
    _ = await home.ask(.show) { $0.file = "f1" }
    try same(home.mac.count("show f1"), 1)
    try same(await home.ask(.retry) { $0.file = "big" }, FolderReply())
    try same(home.mac.count("resolved held"), 1)
    try same(await home.ask(.dismiss) { ($0.kind, $0.number) = ("gossip", 1) }, FolderReply(error: .invalid))
    try same(await home.ask(.showAside), FolderReply(error: .notFound))
  }
  test("all the files with a problem are counted, and fifty are named") { place in
    let home = Home(place)
    try await home.turnOn()
    try home.board().change { state in
      state.problems = (0..<60).map { .init(item: "p\($0)", name: "\($0).mp4", code: "QUOTA", at: 0) }
    }
    await home.settle()
    let folder = try await home.folder()
    try same([folder.problems, folder.unsent, folder.files.count], [60, 60, 50])
  }
  test("a file of a notice is shown while it is in the folder, and nothing else is shown for it") { place in
    let home = Home(place, [row("a"), row("bin", "folder", state: "trashed"), row("b", in: "bin")])
    try await home.turnOn()
    let before = home.mac.did.filter { $0.hasPrefix("show") }.count
    try same(await home.ask(.show) { $0.item = "a" }, FolderReply())
    try same(home.mac.count("show a"), 1)
    for item in ["bin", "b", "nobody"] {
      try same(await home.ask(.show) { $0.item = item }, FolderReply(error: .notFound), item)
    }
    try same(home.mac.did.filter { $0.hasPrefix("show") }.count, before + 1)
  }
  test("a space that went on without a signal is asked about after ten seconds, and it is counted") { place in
    let home = Home(place, [row("a")])
    try await home.turnOn()
    await home.later(1)
    let (before, checks) = (home.space.count("/changes"), home.space.count("/check"))
    func missed() -> Int { home.space.asked.filter { $0.path == "/changes" && $0.query["missed"] == "true" }.count }
    home.space.instead["/check"] = [.ok(["spaces": [["place": 0]]])]
    await home.later(1800)
    try same(home.space.count("/check"), checks + 1)
    try same(missed(), 1)
    try same(home.space.count("/changes"), before + 1)
    await home.later(1000)
    try same(home.space.count("/check"), checks + 1, "twice an hour")
    await home.later(1000)
    try same(home.space.count("/check"), checks + 2)
    try same(missed(), 1)
    home.space.instead["/check"] = [.ok(["spaces": [["place": 0, "error": "UNAUTHORIZED"]]])]
    await home.later(1800)
    try same(home.space.count("/changes"), before + 2, "the journal says what it is")
    try same(missed(), 1)
  }
  test("a signal starts the extension, and an old one does not") { place in
    let home = Home(place, [row("a")], key: "key")
    try await home.turnOn()
    try same(home.wire.said.count, 1)
    await home.keeper.wireOpened()
    await home.settle()
    let join = fields(Data((home.wire.said.last ?? "").utf8))
    try same(join["topic"] as? String, "realtime:space-folder:name")
    func say(_ event: String, _ payload: Fields) async {
      let message: Fields = [
        "topic": "realtime:space-folder:name", "event": event, "payload": payload, "ref": orNull(join["ref"])
      ]
      let bytes = try! JSONSerialization.data(withJSONObject: message)
      await home.keeper.wireSaid(String(decoding: bytes, as: UTF8.self))
      await home.keeper.rest()
    }
    await say("phx_reply", ["status": "ok"])
    await home.settle()
    let before = home.mac.count("signal \(domain)")
    func news(_ seq: Int) -> Fields { ["event": "change", "payload": change([], prev: seq - 1, seq: seq)] }
    await say("broadcast", news(10))
    try same(home.mac.count("signal \(domain)"), before)
    await say("broadcast", news(11))
    try same(home.mac.count("signal \(domain)"), before + 1)
    let asked = home.space.count("/changes")
    home.space.instead["/changes"] = [.refused(403, "RIGHT_LOST")]
    await say("broadcast", ["event": "rights", "payload": ["lost": ["mount"]]])
    await home.settle()
    try same(home.space.count("/changes"), asked + 1)
    try same(home.mac.isKnown(domain), false)
  }
}

// Room -------------------------------------------------------------------------------------------------

private func roomTests() {
  test("the whole space is kept when there is room for it, two files at a time and not on a low battery") { place in
    func file(_ id: String, _ size: Int64, in parent: String = "root") -> Fields {
      row(id, in: parent).merging(["size": size]) { $1 }
    }
    let home = Home(place, [file("a", 1 << 30), row("sub", "folder"), file("b", 2 << 30, in: "sub"), file("c", 1 << 30)])
    try await home.turnOn()
    home.mac.here[domain] = [.init(id: "a", name: "a", size: 1 << 30)]
    home.mac.room = 6 << 30
    try same(await home.ask(.keepWhole) { $0.on = true }, FolderReply())
    try same(try await home.folder().storage.refused, .init(need: 3 << 30, free: 1 << 30))
    try same(try await home.folder().storage.whole, false)
    (home.mac.room, home.mac.isLow) = (100 << 30, true)
    try same(await home.ask(.keepWhole) { $0.on = true }, FolderReply())
    await home.settle()
    let folder = try await home.folder()
    try same(folder.storage.refused, nil)
    try same(folder.storage.whole, true)
    try same(folder.storage.space, 4 << 30)
    try same(folder.storage.kept, 1 << 30)
    try same(folder.power, true)
    try same(home.mac.did.filter { $0.hasPrefix("fetch") }, [])
    home.mac.isLow = false
    await home.later(120)
    try same(home.mac.did.filter { $0.hasPrefix("fetch") }.sorted(), ["fetch b", "fetch c"])
    try same(await home.ask(.keepWhole) { $0.on = false }, FolderReply())
    await home.settle()
    try same(try await home.folder().storage.whole, false)
    try same(home.mac.did.filter { $0.hasPrefix("evict") }, [], "what is here stays here")
  }
  test("no room is made of files that the space may have lost") { _ in
    let ways: [(action: FolderAsk.Action, limit: String?)] = [(.freeUp, nil), (.limit, "10")]
    for (action, limit) in ways {
      let home = Home(try Place(), [row("a").merging(["size": 1]) { $1 }])
      try await home.turnOn()
      home.mac.here[domain] = [.init(id: "a", name: "a", size: 12_000_000_000)]
      home.mac.beforeRemoval = { home.mac.here[$0] = [] }
      // It was brought back from a copy, and nobody on this Mac has heard it.
      home.space.epoch = otherEpoch
      try same(await home.ask(action) { $0.limit = limit }, FolderReply())
      await home.settle(8)
      try same(home.mac.did.filter { $0.hasPrefix("evict") }, [], action.rawValue)
      try same(home.mac.count("remove \(domain)"), 1, action.rawValue)
    }
  }
  test("no room is made of what the space no longer has, for the last copy may be this one") { _ in
    let ways: [(action: FolderAsk.Action, limit: String?)] = [(.freeUp, nil), (.limit, "10")]
    for (action, limit) in ways {
      let home = Home(try Place(), [row("d", "folder"), row("a", in: "d"), row("b"), row("c")])
      try await home.turnOn()
      try home.lie(["a", "b", "c", "nobody"].map { .init(id: $0, name: $0, size: 12_000_000_000) })
      // One was erased for good, another lies in the trash of Soty, and the files are on this Mac still.
      home.space.erase("a")
      home.space.change("b", ["state": "trashed"])
      try same(await home.ask(action) { $0.limit = limit }, FolderReply())
      await home.settle()
      try same(home.mac.did.filter { $0.hasPrefix("evict") }, ["evict c"], action.rawValue)
    }
  }
  test("no room is made while the space does not answer") { _ in
    let ways: [(action: FolderAsk.Action, limit: String?)] = [(.freeUp, nil), (.limit, "10")]
    for (action, limit) in ways {
      let home = Home(try Place(), [row("a")])
      try await home.turnOn()
      try home.lie([.init(id: "a", name: "a", size: 12_000_000_000)])
      home.space.lose = { _, _ in .request }
      try same(await home.ask(action) { $0.limit = limit }, FolderReply())
      await home.settle()
      try same(home.mac.did.filter { $0.hasPrefix("evict") }, [], action.rawValue)
      home.space.lose = { _, _ in nil }
      try same(await home.ask(action) { $0.limit = limit }, FolderReply())
      await home.settle()
      try same(home.mac.did.filter { $0.hasPrefix("evict") }, ["evict a"], action.rawValue)
    }
  }
  test("how much room the folder takes is known when the system names no sizes") { place in
    let home = Home(place, ["a", "b"].map { row($0).merging(["size": 6_000_000_000]) { $1 } })
    try await home.turnOn()
    try home.lie(["a", "b"].map { .init(id: $0, name: $0) })
    home.mac.dates = ["a": start, "b": start.addingTimeInterval(-day)]
    try same(await home.ask(.limit) { $0.limit = "10" }, FolderReply())
    await home.settle()
    try same(home.mac.did.filter { $0.hasPrefix("evict") }, ["evict b"])
    try same(try await home.folder().storage.used, 6_000_000_000)
  }
  test("a limit lets the oldest go, and room is made of everything that is not kept") { place in
    let home = Home(place, ["a", "b", "c", "d"].map { row($0).merging(["size": 1]) { $1 } })
    try await home.turnOn()
    let size: Int64 = 4_000_000_000
    try home.lie(["a", "b", "c", "d"].map { .init(id: $0, name: $0, size: size) })
    home.mac.dates = ["a": start, "b": start.addingTimeInterval(-day), "d": start.addingTimeInterval(-9 * day)]
    try home.outbox().pin(["c"], keep: true)
    try same(await home.ask(.limit) { $0.limit = "10" }, FolderReply())
    await home.settle()
    try same(home.mac.did.filter { $0.hasPrefix("evict") }, ["evict d", "evict b"])
    let folder = try await home.folder()
    try same(folder.storage.limit, "10")
    try same(folder.storage.used, 2 * size)
    try same(await home.ask(.limit) { $0.limit = "11" }, FolderReply(error: .invalid))
    _ = await home.ask(.freeUp)
    await home.settle()
    try same(home.mac.did.filter { $0.hasPrefix("evict") }, ["evict d", "evict b", "evict a"])
  }
}
