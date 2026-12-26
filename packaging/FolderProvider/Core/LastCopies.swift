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
  /// Of a kept file and of the folders above it: where each lies. A new list does not name what was erased.
  static let roadsTable = "create table if not exists roads(item text primary key, folder text not null) without rowid"

  /// Folders the space has no more, and the system has not heard it: a last copy lies in them, or did.
  static let unsaidTable = "create table if not exists unsaid(item text primary key) without rowid"

  /// Kept files, and folders with such files, that the person has taken elsewhere, with the folder they lie in now. The
  /// space has not heard of it, or has refused it. `landed`: it has said yes, and
  /// the list does not show it yet.
  static let takenTable = """
    create table if not exists taken(
      item text primary key, folder text not null, landed integer not null default 0
    ) without rowid
    """

  /// Files that nobody finds, with the first time and how often: a process of the system may end after a minute, and
  /// what it alone remembers would begin anew each time.
  static let soughtTable = """
    create table if not exists sought(item text primary key, since real not null, looks integer not null) without rowid
    """
  /// What has gone to the space anew under these numbers does not take them along when it is thrown away: somebody else
  /// had made them there, or the system knows them by themselves.
  static let guestsTable = "create table if not exists guests(item text primary key) without rowid"

  enum Stay: Int {
    /// Its content was not on this disk when it was looked at: nothing to keep, and nothing to bring for the trash.
    case empty
    case kept
    /// The space has it again. The row remains, for its number is a part of the version the system was told.
    case over
    /// Nobody could see whether its content is here. It is kept, and looked for again.
    case unseen
    var isKept: Bool { self == .kept || self == .unseen }
    /// It has to be looked at.
    var isOpen: Bool { self == .over || self == .unseen }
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
  /// Inside a transaction. `next` is one of `pins`: the system hears of both in the same way, and only of what is new.
  fileprivate func write(_ item: String, _ stay: Stay, next: Int, _ row: SpaceItem? = nil, road: [String] = []) throws {
    let was = try self.stay(of: item)?.stay.isKept ?? false
    try database.run(
      """
      insert into stays values(?, ?, ?, ?)
        on conflict(item) do update set state = excluded.state, at = max(at, excluded.at), body = excluded.body
      """, item, stay.rawValue, was == stay.isKept ? 0 : next, try row.map { try JSONEncoder().encode($0) })
    try database.run("delete from roads where item = ?", item)
    if !stay.isKept { try leave(taken: item) }
    try write(road: road)
  }
  private func write(road: [String]) throws {
    for (place, folder) in zip(road, road.dropFirst()) {
      try database.run(
        "insert into roads values(?, ?) on conflict(item) do update set folder = excluded.folder", place, folder)
    }
  }
  func taken(_ item: String) throws -> String? {
    try database.rows("select folder from taken where item = ?", item) { $0.text(0) }.first ?? nil
  }
  func landed() throws -> [String] {
    try database.rows("select item from taken where landed = 1") { $0.text(0) }.compactMap { $0 }
  }
  func allTaken() throws -> [String] { try database.rows("select item from taken") { $0.text(0) }.compactMap { $0 } }
  func land(taken item: String) throws { try database.run("update taken set landed = 1 where item = ?", item) }
  /// The space has answered that it lies there.
  func land(taken item: String, in folder: String) throws {
    try database.run("update taken set landed = 1 where item = ? and folder = ?", item, folder)
  }
  /// The files whose content has gone to the space under a new number.
  func renewed() throws -> [String] {
    try database.rows("select substr(template, 6) from created where template >= 'lost:' and template < 'lost;'") {
      $0.text(0)
    }.compactMap { $0 }
  }
  /// It is in the space again, and what is written into it from now on is not the content of the new one.
  func forget(renewed item: String) throws { try database.run("delete from created where template = ?", "lost:\(item)") }
  func take(_ item: String, along road: [String]) throws {
    try database.transaction {
      try database.run(
        "insert into taken(item, folder) values(?, ?) on conflict(item) do update set folder = excluded.folder, landed = 0",
        item, road.first ?? "")
      try write(road: [item] + road)
    }
  }
  func leave(taken item: String) throws { try database.run("delete from taken where item = ?", item) }
  /// What Soty has erased and what has gone there anew has another number since. `isOwn`: to throw it away. What
  /// somebody else's file has become since is not theirs either, and a folder that comes back once more goes on from
  /// there.
  func heir(of item: String, _ mirror: Mirror, isOwn: Bool = false) throws -> String {
    var item = item
    for _ in 0..<Mirror.deepest {
      guard try mirror.item(item) == nil, let new = try created("lost:\(item)"),
        try !isOwn || !isGuest(item) || mirror.item(new)?.kind == .folder
      else { break }
      item = new
    }
    return item
  }
  /// The folder has gone to the space under the first number of this road. What lay in it lies there now.
  func follow(_ folder: String, to road: [String]) throws {
    try database.transaction {
      try unbin(folder)
      try leave(taken: folder)
      try write(road: [folder] + road)
    }
  }
  /// Its content has just come, or was written anew.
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
  /// The kept files that lie in this folder. What was laid into the trash by itself is not in it any more, until the
  /// person takes it out of there.
  func kept(in folder: String) throws -> [String] {
    try database.rows(
      """
      with recursive
      apart(item) as (select item from bin where item not in (select item from taken)),
      inside(item) as (
        select item from roads where folder = ?1 and item not in (select item from apart)
        union
        select roads.item from roads join inside on roads.folder = inside.item
          where roads.item not in (select item from apart)
      )
      select item from stays where state in (?2, ?3) and item in (select item from inside) order by item
      """, folder, Stay.kept.rawValue, Stay.unseen.rawValue
    ) { $0.text(0) }.compactMap { $0 }
  }
  func folder(of item: String) throws -> String? {
    try database.rows("select folder from roads where item = ?", item) { $0.text(0) }.first ?? nil
  }
  /// The files on this disk and those that are kept, for the working set.
  func onDisk(after item: String, limit: Int) throws -> [String] {
    try database.rows(
      """
      select item from bases where item > ?1 union select item from stays where state in (?2, ?3) and item > ?1
      order by item limit ?4
      """, item, Stay.kept.rawValue, Stay.unseen.rawValue, limit
    ) { $0.text(0) }.compactMap { $0 }
  }
  func unsaid() throws -> [String] {
    try database.rows("select item from unsaid order by item") { $0.text(0) }.compactMap { $0 }
  }
  /// Once more nobody has found it.
  func misses(_ item: String, now: Date) throws -> (since: Date, looks: Int) {
    try database.run(
      """
      insert into sought values(?, ?, 1) on conflict(item) do update set looks = looks + 1,
        since = case looks when 0 then excluded.since else since end
      """, item, now.timeIntervalSince1970)
    return try database.rows("select since, looks from sought where item = ?", item) {
      (Date(timeIntervalSince1970: $0.double(0)), $0.int(1))
    }.first ?? (now, 1)
  }
  func sought() throws -> [String] { try database.rows("select item from sought") { $0.text(0) }.compactMap { $0 } }
  func forget(sought item: String) throws { try database.run("delete from sought where item = ?", item) }
  func seeks(_ item: String) throws -> Bool {
    try !database.rows("select 1 from sought where item = ?", item) { $0.int(0) }.isEmpty
  }
  /// These folders are out of the trash of this Mac, and what Soty has erased in them is looked for as if for the first
  /// time. In the trash nobody may have found it for long. With a hole in the list nobody knows what was erased, and it
  /// may be any of them. A new list does not name them, so where they lie is written down.
  @discardableResult
  func seek(in folders: Set<String>, _ mirror: Mirror) throws -> Set<String> {
    let isWhole = try mirror.isWhole
    let ids = try downloaded(in: folders, mirror).filter { try !isWhole || mirror.item($0) == nil }
    try database.transaction {
      for id in ids {
        try look(again: id)
        guard try (stay(of: id)?.stay ?? .over).isOpen else { continue }
        try database.run("insert into sought values(?, 0, 0) on conflict(item) do update set since = 0, looks = 0", id)
        let way = try mirror.way(id)
        for (place, folder) in zip(way, way.dropFirst()) {
          try database.run("insert or ignore into roads values(?, ?)", place, folder)
        }
      }
    }
    return ids
  }
  /// The row and every folder it lay in, also when a new list has come since they were erased.
  func road(_ id: String, _ mirror: Mirror) throws -> [String] {
    var places: [String] = []
    var next: String? = id
    while let start = next, places.count < Mirror.deepest {
      next = nil
      for place in try mirror.way(start) {
        places.append(place)
        // The space knows only where it lay before. Or this folder is another one there now.
        let heir = try place == id ? nil : heir(of: place, mirror)
        if let folder = try heir == place ? taken(place) : heir ?? taken(place) {
          next = folder
          break
        }
      }
      if next == nil { next = try folder(of: places.last!) }
    }
    return places
  }

  /// A new list does not name what was erased. In the trash of this Mac it may lie still, and nobody has found it there
  /// yet: where it lay is written down first. Or in a folder that the person has just taken out of there. The list knows
  /// only where that lay before, and not under what number it has gone to the space since.
  func keepRoads(in mirror: Mirror) throws {
    let ids = try downloaded(in: Set(binned() + restoring() + allTaken()), mirror)
    try database.transaction { for id in ids { try write(road: road(id, mirror)) } }
  }
  /// The files on this disk that lie in these folders, or lay there when Soty erased them.
  func downloaded(in folders: Set<String>, _ mirror: Mirror) throws -> Set<String> {
    if folders.isEmpty { return [] }
    let roads = try database.rows("select item from bases where item in (select item from roads)") { $0.text(0) }
    let astray = try mirror.unnamed(roads.compactMap { $0 }).filter { try !folders.isDisjoint(with: road($0, mirror)) }
    return try named(in: folders, mirror).union(astray)
  }
  private func named(in folders: Set<String>, _ mirror: Mirror) throws -> Set<String> {
    let inside = try mirror.inside(folders, alsoErased: true)
    var all: Set<String> = []
    var last = ""
    while true {
      let some = try downloaded(after: last, limit: SpaceFolder.page)
      all.formUnion(some.filter(inside.contains))
      guard some.count == SpaceFolder.page, let next = some.last else { return all }
      last = next
    }
  }
  /// The numbers under which this folder was in the space before.
  func former(of folder: String) throws -> Set<String> {
    var all: Set<String> = [folder]
    var next = [folder]
    while let item = next.popLast() {
      let old = try database.rows(
        "select substr(template, 6) from created where item = ? and template like 'lost:%'", item) { $0.text(0) }
      for id in old.compactMap({ $0 }) where all.insert(id).inserted { next.append(id) }
    }
    return all
  }
  func stands(_ item: String) throws { try database.run("insert or ignore into guests values(?)", item) }
  /// Those of the new numbers that lie here by themselves.
  func stands(where isAlone: (String) throws -> Bool) throws {
    let new = try database.rows(
      """
      select item from created where template >= 'lost:' and template < 'lost;'
        and item not in (select item from guests)
      """
    ) { $0.text(0) }.compactMap { $0 }.filter(isAlone)
    if !new.isEmpty { try database.transaction { for item in new { try stands(item) } } }
  }
  /// Something that Soty had erased went to the space under this number.
  func hasGoneAnew(as item: String) throws -> Bool {
    try !database.rows(
      "select 1 from created where item = ? and template >= 'lost:' and template < 'lost;' limit 1", item
    ) { $0.int(0) }.isEmpty
  }
  func isGuest(_ item: String) throws -> Bool {
    try !database.rows("select 1 from guests where item = ?", item) { $0.int(0) }.isEmpty
  }
  func leave(unsaid item: String) throws { try database.run("insert or ignore into unsaid values(?)", item) }
  func said(_ item: String) throws { try database.run("delete from unsaid where item = ?", item) }
  /// The person has deleted it from the trash too. Its folder may lie there still.
  func forget(copy item: String) throws {
    try setBase(of: item, to: nil)
    try leave(taken: item)
    try database.run("update stays set state = ?, body = null where item = ?", Stay.over.rawValue, item)
  }
}

/// When to look once more for a file that was not found.
struct Absence {
  var next: Date
  var pause: TimeInterval
}

extension SpaceFolder {
  private enum Sight {
    case content(URL, Stillness.Look)
    case empty
    /// It is there, and nobody may look at it.
    case hidden(URL)
    /// It is not there, or the system was busy.
    case nowhere
  }
  private func see(_ id: String) async -> Sight {
    guard let place = await world.place(id) else { return .nowhere }
    guard let look = Stillness.Look(place) else { return .hidden(place) }
    return world.isHere(place) ? .content(place, look) : .empty
  }

  /// Finds what is to be kept and what is not any more. It is asked before the system hears any news, the first of a new
  /// process too: so it also finds what an older Soty has left.
  func keepLastCopies() async throws {
    // Without a list nobody knows what the space has, and what is kept stays so.
    guard try mirror.cursor != nil else { return }
    // Whoever wrote the list down may have been ended before this.
    try outbox.unbin(backIn: mirror)
    let known = try outbox.stays()
    let here = try lastCopies().union(known.filter { $0.value == .unseen }.keys)
    // Whoever is not looked for any more has no time to be looked for either: a time that is over would call for ever.
    absences.withLock { $0 = $0.filter { here.contains($0.key) && (known[$0.key] ?? .over).isOpen } }
    try await look(at: here)
    // Of a list with a hole nobody knows what was erased in it, and what seems to be in the space may be gone.
    guard try mirror.isWhole else { return }
    let found = try outbox.sought().filter { try !isSought($0) }
    // All at once: each write by itself waits for the disk, and after a hole in the list there may be thousands.
    if !found.isEmpty { try outbox.database.transaction { for id in found { try outbox.forget(sought: id) } } }
    // The space has it where it was taken, and somebody may move it from there.
    for id in try outbox.landed() where try mirror.isLive(id) { try outbox.leave(taken: id) }
    for id in try outbox.renewed() where try mirror.isLive(id) { try outbox.forget(renewed: id) }
    let over = try outbox.stays().filter { $0.value == .unseen || $0.value != .over && !here.contains($0.key) }.keys
    if over.isEmpty { return }
    try outbox.database.transaction {
      let next = try outbox.pins() + 1
      for id in over where try !isLastCopy(id) { try outbox.write(id, .over, next: next) }
    }
  }

  /// The same for what has just come into the trash: a moment after the answer the system could have emptied it. It hears
  /// of a file with this very answer, and so one that cannot be found is kept as well.
  func keepLastCopies(of id: String) async throws {
    if try (mirror.item(id) ?? outbox.inBin(id))?.kind == .file {
      try note([(id, await see(id))], isAsked: true)
    } else {
      try await look(at: downloaded(in: [id]))
    }
  }
  /// The same for what comes out of the trash with a folder that Soty has erased.
  func keepLastCopies(leaving folder: String) async throws {
    let known = try outbox.stays()
    let inside = try downloaded(in: outbox.former(of: folder))
    try await each(inside.filter { (known[$0] ?? .over).isOpen }.sorted(), see) { try note($0) }
  }
  func looksAnew(in folder: String) throws {
    let ids = try outbox.seek(in: outbox.former(of: folder), mirror)
    absences.withLock { all in ids.forEach { all[$0] = nil } }
  }
  /// Its content lies on this disk only after the answer that brings it, so nobody can look for it there yet.
  func keepLastCopy(broughtNow item: SpaceItem) throws {
    try outbox.look(again: item.id)
    try outbox.database.transaction {
      guard try isLastCopy(item.id) else { return }
      try outbox.write(
        item.id, .kept, next: try outbox.pins() + 1, try mirror.item(item.id) ?? outbox.inBin(item.id) ?? item,
        road: try road(item.id))
      absences.withLock { $0[item.id] = nil }
    }
  }

  private func look(at ids: Set<String>) async throws {
    let known = try outbox.stays()
    let now = world.clock()
    let resting = absences.withLock { $0.filter { $0.value.next > now } }
    let new = ids.filter { (known[$0] ?? .over).isOpen && resting[$0] == nil }.sorted()
    try await each(new, see) { try note($0) }
  }
  private func each<T>(
    _ ids: [String], _ look: @escaping (String) async -> T, then: ([(String, T)]) throws -> Void
  ) async throws {
    for start in stride(from: 0, to: ids.count, by: Self.looks) {
      try then(
        await withTaskGroup(of: (String, T).self) { group in
          for id in ids[start..<min(start + Self.looks, ids.count)] { group.addTask { (id, await look(id)) } }
          return await group.reduce(into: []) { $0.append($1) }
        })
    }
  }

  /// The person has taken it out of the trash, and the space does not know it yet. The news of a number would say where
  /// it lay, and the system would put it back there. It is told about when it has arrived.
  func comingBack(since pins: Int) async throws -> Set<String> {
    let ids = try outbox.stayed(after: pins).filter { try !mirror.isLive($0) && !outbox.isBehind($0) }
    var back: Set<String> = []
    try await each(ids, world.place) { seen in
      for (id, place) in seen where Self.isOutside(place) { back.insert(id) }
    }
    return back
  }
  /// It lies on this disk, and not in the trash.
  static func isOutside(_ place: URL?) -> Bool { place.map { !$0.pathComponents.contains(".Trash") } ?? false }
  private func note(_ seen: [(String, Sight)], isAsked: Bool = false) throws {
    let now = world.clock()
    var givenUp: [String] = []
    try outbox.database.transaction {
      let next = try outbox.pins() + 1
      for (id, sight) in seen {
        let old = try outbox.stay(of: id)?.stay
        // While the disk was asked, its content may have come, or it has gone back to the space.
        guard (old ?? .over).isOpen, try isLastCopy(id) else { continue }
        func keep(_ stay: Outbox.Stay, _ place: URL?, _ look: Stillness.Look?) throws {
          let road = try self.road(id)
          guard let row = try mirror.item(id) ?? outbox.inBin(id) ?? erased(id, road, place, look) else { return }
          try outbox.write(id, stay, next: next, row, road: road)
        }
        switch sight {
        case .content(let place, let look): try keep(.kept, place, look)
        case .empty: try outbox.write(id, .empty, next: next)
        case .hidden(let place): try keep(.unseen, place, nil)
        // Of what the space has refused there is no other copy for certain. Any other may have been emptied long ago, and
        // the system would load all it cannot find.
        case .nowhere:
          if try isAsked || outbox.isBehind(id) { try keep(.unseen, nil, nil) }
          if try isSought(id), try !isOnTheWay(id) {
            let (since, looks) = try outbox.misses(id, now: now)
            // The Mac may have slept all that time, and the system is busy when it wakes: a look that comes long after
            // the one before it is not enough then.
            let last = absences.withLock { $0[id]?.next }
            let isAwake = last.map { now.timeIntervalSince($0) < Self.punctual } ?? false
            guard looks > Self.manyLooks, isAwake, now.timeIntervalSince(since) >= Self.longSearch else { break }
            try outbox.write(id, .empty, next: next)
            try outbox.forget(sought: id)
            absences.withLock { $0[id] = nil }
            givenUp.append(id)
            continue
          }
        }
        absences.withLock { all in
          switch sight {
          case .content, .empty: all[id] = nil
          // The system looks for a file that is not there most of a second.
          case .hidden, .nowhere:
            let pause = min(Self.tidying, all[id].map { $0.pause * 2 } ?? Self.absent)
            all[id] = Absence(next: now.addingTimeInterval(pause), pause: pause)
          }
        }
      }
    }
    // Their folders were held for them.
    for id in givenUp { try letGo(above: id) }
  }
  static let absent: TimeInterval = 10
  /// So long and so often a file is looked for, whether one process lives until then or many.
  static let longSearch: TimeInterval = 86_400
  static let manyLooks = 10
  /// A look that comes later than this after its time comes after a sleep.
  static let punctual: TimeInterval = 300
  /// When `keepLastCopies` is to be asked again although nothing has happened. Only this process comes back for it: a new
  /// one looks by itself, and woken for a file that is nowhere it would begin anew each time.
  var nextLook: Date? { absences.withLock { $0.values.map(\.next).min() } }

  /// The space may not have its content: it lies in the trash of this Mac, by itself or with a folder, or is on its way
  /// out of there, or the space has refused what was written last. A deletion the space has not heard of yet takes
  /// nothing from it.
  private func isLastCopy(_ id: String) throws -> Bool {
    if try outbox.isBehind(id) || isLeftBehind(id) || isSought(id) { return true }
    if try mirror.isLive(id) { return false }
    return try isInTrash(id) || isTaken(id)
  }
  /// It lay in a folder that has gone to the space anew, or that Soty has erased and the person has just taken out of
  /// the trash, and nobody could find it here when that came back: the system may have been busy. This may be the last
  /// copy, so it is looked for, but not for ever. Soty may have erased the file and not the folder.
  func isSought(_ id: String) throws -> Bool {
    guard try mirror.item(id) == nil, try outbox.base(of: id) != nil, try outbox.created("lost:\(id)") == nil,
      try (outbox.stay(of: id)?.stay ?? .over) == .over, try !wasDeletedThere(id)
    else { return false }
    return try outbox.taken(id) != nil || outbox.seeks(id)
      || road(id).dropFirst().contains { try outbox.heir(of: $0, mirror) != $0 || isNotBackYet($0) }
  }
  /// Soty has erased it when its folder was back already: somebody did not want this very file, or a folder in there with
  /// all that was in it, which goes after its files. Nobody has touched the folders that live since, or it could have
  /// been in the trash then. With a hole in the list nobody can tell.
  private func wasDeletedThere(_ id: String) throws -> Bool {
    let way = try mirror.way(id)
    guard try mirror.isWhole, let home = try way.dropFirst().firstIndex(where: mirror.isLive),
      try !way[..<home].contains(where: isTakenOut)
    else { return false }
    let last = try way[home...].map(mirror.seq).max() ?? 0
    return try mirror.seq(of: id) > last
  }
  /// Soty has erased it, and here the person has taken it out of the trash.
  private func isTakenOut(_ id: String) throws -> Bool {
    try outbox.taken(id) != nil || outbox.heir(of: id, mirror) != id
  }
  /// It is out of the trash of this Mac, and the space has neither brought it back nor made it anew yet.
  private func isNotBackYet(_ folder: String) throws -> Bool {
    try !mirror.isLive(folder) && outbox.taken(folder) != nil && outbox.heir(of: folder, mirror) == folder
  }
  /// Its folder is in the trash, or not in the space yet. While that lasts nobody gives the file up, however long: when
  /// the folder is back, it is the last copy still.
  private func isOnTheWay(_ id: String) throws -> Bool {
    try isInTrash(id) || road(id).dropFirst().contains(where: isNotBackYet)
  }
  /// The person has moved it, by itself or with a folder, and the space does not have it there yet.
  func isTaken(_ id: String) throws -> Bool { try road(id).contains { try outbox.taken($0) != nil } }
  /// By itself or with a folder, in that of this Mac.
  func isInTrash(_ id: String) throws -> Bool {
    try road(id).contains {
      // Its name there stays until the space has heard that the person took it out.
      try outbox.nameInBin($0) != nil && outbox.taken($0) == nil && (!mirror.isLive($0) || outbox.isLeaving($0))
    }
  }
  /// It lay in the trash of this Mac and does so no more: it is back with its folder, or was taken out of that. Or the
  /// space has refused what was written last, and somebody else has thrown the file away. The space does not have it in
  /// any folder that lives, and the news would not say where it is. When Soty has erased it, it is to go there as a new
  /// file, whatever has become of its folder meanwhile.
  func isLeftBehind(_ id: String) throws -> Bool {
    guard try outbox.stay(of: id)?.stay.isKept == true, try !isInTrash(id) else { return false }
    // The space may have an older one where it lay before, and that is not the folder it lies in now.
    if try outbox.isBehind(id) { return try !mirror.isLive(id) || isTaken(id) }
    if try mirror.isLive(id) { return false }
    // What was thrown away by itself has come back by itself, and then the news name it.
    return try outbox.taken(id) != nil || mirror.item(id) == nil && outbox.kept(id)?.state == .active
  }
  /// The system says so before the space has heard of it, and with no connection that takes long. A folder may live and
  /// have a last copy in it all the same. Out of the trash it is written down also when nobody has found anything there
  /// yet: once Soty has erased it, nothing else would say that the person has it.
  func take(_ id: String, to folder: String) throws {
    let held = try outbox.stay(of: id)?.stay.isKept == true ? [id] : outbox.kept(in: id)
    if try held.isEmpty && !isUnseen(id) { return }
    if try held.contains(where: isLeftBehind) { try letGo(above: id) }
    try outbox.take(id, along: road(folder))
  }
  /// It lies in the trash of this Mac with what was on this disk, and nobody has found that there yet. Of what the system
  /// has emptied nothing is left to look for: that is held as a thing in the trash until the space gives it back.
  private func isUnseen(_ id: String) throws -> Bool {
    guard try isInTrash(id) else { return false }
    func isOpen(_ file: String) throws -> Bool { try (outbox.stay(of: file)?.stay ?? .over).isOpen }
    if try outbox.base(of: id) != nil { return try isOpen(id) }
    return try downloaded(in: [id]).contains(where: isOpen)
  }
  /// The space has it in a folder that lives.
  func arrived(_ id: String) throws {
    // With a hole in the list it only seems so.
    guard try mirror.isWhole else { return }
    if try outbox.landed().contains(id) { try outbox.leave(taken: id) }
    guard try outbox.stay(of: id)?.stay.isKept == true, try !isLastCopy(id) else { return }
    try outbox.database.transaction { try outbox.write(id, .over, next: try outbox.pins() + 1) }
  }
  /// The folders above it have no more to wait for it, and would lie there empty. Their numbers may have passed while
  /// they lay in the trash, and nothing else would name them. The system is to ask.
  func letGo(above id: String) throws {
    let folders = try road(id).dropFirst().filter { try !mirror.isLive($0) }
    for folder in folders { try outbox.leave(unsaid: folder) }
    if !folders.isEmpty { try wakes(world.clock()) }
  }
  /// Such files, those that are still looked for, and the folders above them that were erased or that somebody else has
  /// thrown away. Until the files have gone to the space, the system must not hear that there is none of these: it
  /// would take the last copies away, with their folder too.
  func notGone() throws -> Set<String> {
    // The list may say already that a folder is back, and whoever has written that has not looked through it yet.
    try outbox.unbin(backIn: mirror)
    var all: Set<String> = []
    for id in try leftBehind() + cameAnew().filter(isSought) {
      all.formUnion(try road(id).filter { try !mirror.isLive($0) })
    }
    return all
  }
  /// The person empties the trash of this folder, and what lay in it is nowhere then. But they may have taken a file out
  /// of it before, and the space has not heard of that: only the disk knows.
  func forgetCopies(in folder: String) async throws {
    // Somebody may have moved the folder that one of them lies in, and then it is not in this one any more.
    let ids = try outbox.kept(in: folder).filter { try !mirror.isLive($0) && road($0).contains(folder) }
    var outside: [String: URL] = [:]
    try await each(ids, world.place) { seen in
      for (id, place) in seen {
        if Self.isOutside(place) {
          outside[id] = place
        } else {
          try outbox.catchesUp(id)
          try outbox.forget(copy: id)
        }
      }
    }
    for (id, place) in outside {
      // Where nobody can say in what folder it lies, no folder is held for it.
      let root = try mirror.root ?? ""
      try take(id, to: await world.holder(place.deletingLastPathComponent()) ?? root)
    }
    let former = try outbox.former(of: folder)
    for id in try outbox.sought() where try road(id).contains(where: former.contains) { try outbox.forget(sought: id) }
    try letGo(above: folder)
  }
  /// All of them that the list of the space can lead to.
  private func lastCopies() throws -> Set<String> {
    var all = Set(try outbox.behind())
    let binned = Set(try outbox.binned())
    let thrown = try binned.filter { try !mirror.isLive($0) }
    // The space has not heard of the deletion yet, and has what is alive in such a folder. The rest was erased there.
    let leaving = try binned.subtracting(thrown).filter(outbox.isLeaving)
    if !leaving.isEmpty { all.formUnion(try downloaded(in: leaving).filter { try mirror.item($0) == nil }) }
    all.formUnion(try cameAnew())
    if thrown.isEmpty { return all }
    for id in thrown where try (mirror.item(id) ?? outbox.inBin(id))?.kind == .file { all.insert(id) }
    return try all.union(downloaded(in: thrown))
  }
  /// Of a folder that has gone to the space anew, or is about to, nobody has found all files, perhaps.
  private func cameAnew() throws -> Set<String> {
    let anew = try Set(
      outbox.goneAnew().filter { try mirror.item($0) == nil } + outbox.allTaken().filter { try !mirror.isLive($0) })
    let inside = try anew.isEmpty ? [] : downloaded(in: anew)
    return try inside.union(outbox.sought()).filter { try mirror.item($0) == nil }
  }
  func leftBehind() throws -> [String] {
    try outbox.stays().filter { $0.value.isKept }.keys.filter(isLeftBehind)
  }
  private func downloaded(in folders: Set<String>) throws -> Set<String> { try outbox.downloaded(in: folders, mirror) }

  func road(_ id: String) throws -> [String] { try outbox.road(id, mirror) }

  /// Soty has erased it with its folder before anybody wrote its row down. What the system has to hear can be read from
  /// the disk.
  private func erased(_ id: String, _ road: [String], _ place: URL?, _ look: Stillness.Look?) throws -> SpaceItem? {
    guard let place, let version = try outbox.base(of: id), let parent = road.dropFirst().first else { return nil }
    let name = place.lastPathComponent
    return SpaceItem(
      id: id, parentId: parent, kind: .file, name: name, title: name, state: .active, contentV: version, metaV: 0,
      seq: 0, size: look?.size, modifiedAt: look.map { ISO8601DateFormatter().string(from: $0.changed) })
  }
}
