import Foundation

private let name = "space-folder:one"
private let wanted = ["d": Secret(name)]
private let site = URL(string: "https://soty.test/team/one")!

private func fields(_ step: FolderLine.Step?) -> Fields {
  guard case .send(let text) = step else { return [:] }
  return FolderCore.fields(Data(text.utf8))
}
private func said(_ event: String, _ payload: Fields = [:], ref: String? = nil, topic: String = "realtime:\(name)") -> String {
  let message: Fields = ["topic": topic, "event": event, "payload": payload, "ref": orNull(ref)]
  return String(decoding: try! JSONSerialization.data(withJSONObject: message), as: UTF8.self)
}
private func signal(_ event: String, _ payload: Fields) -> String {
  said("broadcast", ["type": "broadcast", "event": event, "payload": payload])
}
/// Connected, and the channel is ours.
private func joined() throws -> FolderLine {
  var line = FolderLine(key: "key")
  _ = line.want(wanted, now: start)
  try same(line.tick(now: start, chance: 0), [.open])
  let ref = fields(line.opened(now: start).first)["ref"] as? String
  try same(line.heard(said("phx_reply", ["status": "ok"], ref: ref), now: start) { _ in nil }, [.ask("d")])
  try check(line.isLive("d"))
  return line
}

func lineTests() {
  test("the channel of a space is joined by its name, and then the journal is asked once") { _ in
    try same(
      FolderLine.address(of: FakeServer.base, key: "key")?.absoluteString,
      "wss://server.test/realtime/v1/websocket?apikey=key&vsn=1.0.0")
    var line = FolderLine(key: "key")
    try same(line.tick(now: start, chance: 0), [], "there is nothing to hear")
    try same(line.want(wanted, now: start), [])
    try same(line.tick(now: start, chance: 0), [.open])
    try same(line.tick(now: start, chance: 0), [], "it is opening")
    let steps = line.opened(now: start)
    try same(steps.count, 1)
    let join = fields(steps[0])
    try same(join["topic"] as? String, "realtime:\(name)")
    try same(join["event"] as? String, "phx_join")
    let payload = join["payload"] as? Fields
    try same((payload?["config"] as? Fields)?["private"] as? Bool, true)
    try same(payload?["access_token"] as? String, "key")
    try check(!line.isLive("d"), "nobody has said yes")
    let yes = said("phx_reply", ["status": "ok"], ref: join["ref"] as? String)
    try same(line.heard(yes, now: start) { _ in nil }, [.ask("d")])
    try same(line.heard(yes, now: start) { _ in nil }, [])
    try same(line.want(wanted, now: start), [])
  }
  test("a refused channel is asked about at once and tried again later") { _ in
    var line = FolderLine(key: "key")
    _ = line.want(wanted, now: start)
    _ = line.tick(now: start, chance: 0)
    let ref = fields(line.opened(now: start).first)["ref"] as? String
    let no = said("phx_reply", ["status": "error"], ref: ref)
    try same(line.heard(no, now: start) { _ in nil }, [.ask("d")])
    try check(!line.isLive("d"))
    try same(line.want(wanted, now: start), [], "the same name is not tried again at once")
    let next = line.want(["d": Secret("space-folder:two")], now: start)
    try same(next.map { fields($0)["event"] as? String }, ["phx_leave", "phx_join"])
    try same(fields(next.last)["topic"] as? String, "realtime:space-folder:two")
  }
  test("a change is handed on, and the last word of a channel names who has lost the space") { _ in
    var line = try joined()
    let news = signal("change", change([row("a", seq: 12)], prev: 11, seq: 12))
    guard case .change("d", let heard)? = line.heard(news, now: start, mount: { _ in nil }).first else {
      throw Broken(description: "no change")
    }
    try same(heard.seq, 12)
    try same(line.heard(said("change"), now: start) { _ in nil }, [])
    try same(line.heard("{", now: start) { _ in nil }, [])
    for (lost, isLost) in [(["mine"], true), (["other"], false)] {
      var line = try joined()
      let steps = line.heard(signal("rights", ["lost": lost]), now: start) { _ in "mine" }
      try same(fields(steps.first)["event"] as? String, "phx_leave")
      try same(steps.last, .rights("d", isLost: isLost))
      try check(!line.isLive("d"))
    }
  }
  test("a dead connection is opened anew, later each time, and a pulse keeps it") { _ in
    var line = try joined()
    try same(line.tick(now: start.addingTimeInterval(24), chance: 1), [])
    let pulse = line.tick(now: start.addingTimeInterval(25), chance: 1)
    try same(pulse.map { fields($0)["event"] as? String }, ["heartbeat"])
    try same(line.tick(now: start.addingTimeInterval(101), chance: 1), [.close])
    var now = start.addingTimeInterval(101)
    for pause in [2.0, 4, 8, 16, 30, 30] {
      try same(line.tick(now: now.addingTimeInterval(pause - 0.5), chance: 1), [], "\(pause)")
      now.addTimeInterval(pause)
      try same(line.tick(now: now, chance: 1), [.open], "\(pause)")
      _ = line.closed(now: now, chance: 1)
    }
    line = try joined()
    try same(line.awoke(now: start, chance: 0), [.close])
    try same(line.tick(now: start, chance: 0), [.open])
    try same(line.tick(now: start.addingTimeInterval(16), chance: 1), [.close], "nobody answers")
    line = try joined()
    try same(line.want([:], now: start), [.close])
    try same(line.tick(now: start.addingTimeInterval(500), chance: 0), [])
  }
  test("a trial counts gigabytes of its own, and nobody else does") { _ in
    try same(FolderRoom.bytes(10), 10_000_000_000)
    FolderRoom.gigabyte = 100_000_000
    defer { FolderRoom.gigabyte = 1_000_000_000 }
    let files = (0..<12).map { FolderRoom.File(id: "f\($0)", size: 100_000_000, isKept: false, opened: nil) }
    try same(await FolderRoom.release(files, limit: 10) { _ in true }, 900_000_000)
  }
  test("the room of a folder is made by what was not opened for the longest time") { _ in
    let gigabyte: Int64 = 1_000_000_000
    func file(_ id: String, _ size: Int64, _ days: Double?, isKept: Bool = false) -> FolderRoom.File {
      .init(id: id, size: size * gigabyte, isKept: isKept, opened: days.map { start.addingTimeInterval(-$0 * day) })
    }
    let files = [
      file("new", 3, 1), file("old", 1, 30), file("never", 1, nil), file("kept", 4, 90, isKept: true), file("open", 2, 60)
    ]
    var gone: [String] = []
    let left = await FolderRoom.release(files, limit: 10) { id in
      if id == "open" { return false }
      gone.append(id)
      return true
    }
    try same(gone, ["never", "old"])
    try same(left, 9 * gigabyte)
    gone = []
    _ = await FolderRoom.release(files, limit: 50) { id in
      gone.append(id)
      return true
    }
    try same(gone, [])
  }
  test("a file that has just come is not older than one that came before it") { place in
    // The disk has not written down the reading of either, as with a file of the folder.
    let long = Date().addingTimeInterval(-day)
    func come(_ name: String, read: Date) throws -> FolderRoom.File {
      var file = place.file(name)
      try Data(name.utf8).write(to: file)
      var times = URLResourceValues()
      times.contentAccessDate = read
      try file.setResourceValues(times)
      return .init(id: name, size: 600_000_000, isKept: false, opened: FolderRoom.opened(place.file(name)))
    }
    func gone(_ files: [FolderRoom.File]) async -> [String] {
      var gone: [String] = []
      FolderRoom.gigabyte = 100_000_000
      defer { FolderRoom.gigabyte = 1_000_000_000 }
      _ = await FolderRoom.release(files, limit: 10) { id in
        gone.append(id)
        return true
      }
      return gone
    }
    let earlier = try come("b", read: long)
    try await Task.sleep(nanoseconds: 20_000_000)
    let later = try come("a", read: long)
    try same(await gone([later, earlier]), ["b"])
    let read = try come("c", read: Date().addingTimeInterval(day))
    let last = try come("d", read: long)
    try same(await gone([read, last]), ["d"], "a reading that the disk has written down counts")
    try same(FolderRoom.opened(place.file("nobody")), nil)
  }
  test("only a page of the space itself is opened for the extension") { _ in
    for (address, isIn) in [
      ("https://soty.test/team/one", true), ("https://soty.test/team/one?item=a", true),
      ("https://soty.test/team/one/files", true), ("https://soty.test/team/oneself", false),
      ("https://evil.test/team/one", false), ("file:///team/one", false)
    ] {
      try same(FolderKeeper.isIn(site, URL(string: address)!), isIn, address)
    }
    try same(FolderKeeper.window(site).absoluteString, "https://soty.test/team/one?spaceFolder=1")
  }
}
