import Foundation

/// The system empties a file as soon as it has been sent, whenever it wants room, and asks nobody. That is right only
/// for what the space can bring again. What was thrown away may lie on this Mac and nowhere else: Soty erases it after
/// its seven days, or as soon as somebody empties the trash there, and tells the Mac later or not at all. Such a file
/// is kept from the moment it lies in the trash of this Mac until the space has it again.
extension Outbox {
  static let staysTable = """
    create table if not exists stays(
      item text primary key, state integer not null, at integer not null, body blob
    ) without rowid
    """

  enum Stay: Int {
    /// Its content was not on this disk when it was looked at: nothing to keep, and nothing to bring for the trash.
    case empty
    case kept
    /// The space has it again. The row remains, for its number is a part of the version the system was told.
    case over
  }

  func stays() throws -> [String: Stay] {
    let all = try database.rows("select item, state from stays") { row in
      row.text(0).flatMap { item in Stay(rawValue: row.int(1)).map { (item, $0) } }
    }
    return Dictionary(all.compactMap { $0 }) { one, _ in one }
  }
  func stay(of item: String) throws -> (stay: Stay, at: Int)? {
    try database.rows("select state, at from stays where item = ?", item) { (Stay(rawValue: $0.int(0)) ?? .kept, $0.int(1)) }
      .first
  }
  /// The number is one of `pins`: the system hears of both in the same way.
  func stay(_ kept: [SpaceItem], empty: [String], over: [String]) throws {
    try database.transaction {
      let next = try pins() + 1
      func write(_ item: String, _ stay: Stay, at: Int, _ body: Data?) throws {
        try database.run(
          """
          insert into stays values(?, ?, ?, ?)
            on conflict(item) do update set state = excluded.state, at = max(at, excluded.at), body = excluded.body
          """, item, stay.rawValue, at, body)
      }
      for row in kept { try write(row.id, .kept, at: next, try JSONEncoder().encode(row)) }
      for item in empty { try write(item, .empty, at: 0, nil) }
      for item in over { try write(item, .over, at: next, nil) }
    }
  }
  /// Its content has just come.
  func look(again item: String) throws {
    try database.run("update stays set state = ? where item = ? and state = ?", Stay.over.rawValue, item, Stay.empty.rawValue)
  }
  func stayed(after at: Int) throws -> [String] {
    try database.rows("select item from stays where at > ? order by at, item", at) { $0.text(0) }.compactMap { $0 }
  }
  /// The row of a kept file, for the time when Soty has none any more.
  func kept(_ item: String) throws -> SpaceItem? {
    try database.rows("select body from stays where item = ?", item) { row in
      try row.data(0).map { try JSONDecoder().decode(SpaceItem.self, from: $0) }
    }.first ?? nil
  }
}

extension SpaceFolder {
  /// Finds what is to be kept and what is not any more. True: the system has to hear of it.
  ///
  /// It is asked at the start, after every look at the server and before the system hears that a file is in the trash,
  /// and so it also finds what an older Soty has left without this.
  @discardableResult
  func keepLastCopies() async throws -> Bool {
    let here = try lastCopies()
    let known = try outbox.stays()
    let new = here.filter { known[$0] == nil || known[$0] == .over }.sorted()
    let over = known.filter { $0.value != .over && !here.contains($0.key) }.map(\.key)
    if new.isEmpty && over.isEmpty { return false }
    var kept: [SpaceItem] = []
    var empty: [String] = []
    for start in stride(from: 0, to: new.count, by: Self.looks) {
      let places = await withTaskGroup(of: (String, URL?).self) { group in
        for id in new[start..<min(start + Self.looks, new.count)] { group.addTask { (id, await self.world.place(id)) } }
        return await group.reduce(into: [(String, URL?)]()) { $0.append($1) }
      }
      for (id, place) in places {
        // Only a file that was seen without its content has none. Whatever cannot be found may be here.
        let look = place.flatMap(Stillness.Look.init)
        if let place, look != nil, !world.isHere(place) {
          empty.append(id)
        } else if let row = try mirror.item(id) ?? outbox.inBin(id) ?? erased(id, place, look) {
          kept.append(row)
        }
      }
    }
    try outbox.stay(kept, empty: empty, over: over)
    return !kept.isEmpty || known.contains { $0.value == .kept && !here.contains($0.key) }
  }

  /// Files whose content the space may not have: they lie in the trash of this Mac, by themselves or with a folder, or
  /// the space has refused what was written last. A deletion the space has not heard of yet takes nothing from it.
  private func lastCopies() throws -> Set<String> {
    var all = Set(try outbox.behind())
    let thrown = Set(try outbox.binned().filter { try !mirror.isLive($0) })
    if thrown.isEmpty { return all }
    for id in thrown where try (mirror.item(id) ?? outbox.inBin(id))?.kind == .file { all.insert(id) }
    var last = ""
    while true {
      let some = try outbox.downloaded(after: last, limit: Self.page)
      for id in some where try mirror.way(id).contains(where: thrown.contains) { all.insert(id) }
      guard some.count == Self.page, let next = some.last else { return all }
      last = next
    }
  }

  /// Soty has erased it with its folder before anybody wrote its row down. What the system has to hear can be read from
  /// the disk.
  private func erased(_ id: String, _ place: URL?, _ look: Stillness.Look?) throws -> SpaceItem? {
    guard let place, let look, let version = try outbox.base(of: id), let parent = try mirror.way(id).dropFirst().first
    else { return nil }
    let name = place.lastPathComponent
    return SpaceItem(
      id: id, parentId: parent, kind: .file, name: name, title: name, state: .active, contentV: version, metaV: 0,
      seq: 0, size: look.size, modifiedAt: ISO8601DateFormatter().string(from: look.changed))
  }
}
