import Foundation

/// Why a deleted file came back.
enum Reason: Equatable {
  /// A catalogue is deleted in Soty.
  case catalog
  /// These catalogues stand on it.
  case inUse([String])
  case noRight
  /// Somebody else has changed it, and the person had not seen that yet.
  case changed
  /// «Повернути».
  case person
  /// The server has kept it and did not say why.
  case kept
  /// It has not come back, and it was in use. These are the launches; none when only tasks had it.
  case launched([String])
}

/// `{"code": "inUse", "names": ["…"]}`: the app shows it, and it may be of another version.
extension Reason: Codable {
  private enum Key: String, CodingKey { case code, names }
  var code: String {
    switch self {
    case .catalog: return "catalog"
    case .inUse: return "inUse"
    case .noRight: return "noRight"
    case .changed: return "changed"
    case .person: return "person"
    case .kept: return "kept"
    case .launched: return "launched"
    }
  }
  func encode(to encoder: Encoder) throws {
    var fields = encoder.container(keyedBy: Key.self)
    try fields.encode(code, forKey: .code)
    switch self {
    case .inUse(let names), .launched(let names): try fields.encode(names, forKey: .names)
    default: break
    }
  }
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    let names = (try? fields.decode([String].self, forKey: .names)) ?? []
    switch try fields.decode(String.self, forKey: .code) {
    case "catalog": self = .catalog
    case "inUse": self = .inUse(names)
    case "launched": self = .launched(names)
    case "noRight": self = .noRight
    case "changed": self = .changed
    case "person": self = .person
    default: self = .kept
    }
  }
}

// What has become of a file that vanished, until the system has heard it.
extension Outbox {
  /// A file that takes the name of a vanished one within this time replaces it. Between two actions of the person,
  /// and not of the server: that may be out of reach for hours.
  static let replacing: TimeInterval = 10

  static let vanishedTable = """
    create table if not exists vanished(
      item text primary key, parent text not null, name_key text not null, at real not null, reason blob,
      owed integer not null default 0, newcomer text, landed integer not null default 0,
      offline integer not null default 0
    ) without rowid
    """

  /// The time is that of the first call: the system asks again and again until it has an answer.
  func vanishes(_ item: SpaceItem, now: Date) throws {
    try database.transaction {
      try database.run("delete from vanished where item = ? and reason is not null", item.id)
      try database.run(
        "insert or ignore into vanished(item, parent, name_key, at) values(?, ?, ?, ?)",
        item.id, item.parentId ?? "", ItemName.key(item.name), now.timeIntervalSince1970)
    }
  }

  /// It comes back, and the system still has to be told so.
  func returns(_ item: String, _ reason: Reason) throws {
    try database.run(
      "update vanished set reason = ?, owed = 1 where item = ?", try JSONEncoder().encode(reason), item)
  }
  /// What the system is to hear about a deletion it repeats; nil when nothing is decided yet.
  func owed(_ item: String) throws -> Reason? {
    try database.rows("select reason from vanished where item = ? and owed = 1", item) {
      try $0.data(0).map { try JSONDecoder().decode(Reason.self, from: $0) }
    }.first ?? nil
  }
  func paid(_ item: String) throws { try database.run("update vanished set owed = 0 where item = ?", item) }
  /// It is in the trash of the space, or the person has put it back themselves.
  func forget(vanished item: String) throws { try database.run("delete from vanished where item = ?", item) }

  /// The person has put it back, and nothing was decided yet.
  func undone(_ item: String) throws {
    try database.run("delete from vanished where item = ? and reason is null", item)
  }

  /// The server could not be asked at once, and the notice will say so.
  func waited(_ items: [String]) throws {
    for item in items { try database.run("update vanished set offline = 1 where item = ?", item) }
  }

  // One file in the place of another ---------------------------------------------------------------

  /// On the disk before anybody is asked. `newcomer` is the key of a creation or the id of a file that was moved.
  func takesPlace(_ newcomer: String, in parent: String, named name: String, now: Date) throws {
    try database.run(
      """
      update vanished set newcomer = ? where parent = ? and name_key = ? and item <> ? and landed = 0
        and at >= ? and at <= ?
      """, newcomer, parent, ItemName.key(name), newcomer, now.timeIntervalSince1970 - Self.replacing,
      now.timeIntervalSince1970)
  }
  func landed(_ newcomer: String, as id: String) throws {
    try database.run("update vanished set newcomer = ?, landed = 1 where newcomer = ?", id, newcomer)
  }
  /// The new file will not come after all. Returns those that have come back and were to be told about with it.
  func gaveUp(_ newcomer: String) throws -> [(item: String, reason: Reason)] {
    try database.transaction {
      let old = try database.rows(
        "select item, reason from vanished where newcomer = ? and landed = 0 and reason is not null", newcomer
      ) { row -> (item: String, reason: Reason) in
        (row.text(0) ?? "", try JSONDecoder().decode(Reason.self, from: row.data(1) ?? Data()))
      }
      try database.run("update vanished set newcomer = null where newcomer = ? and landed = 0", newcomer)
      return old
    }
  }
  func hasNewcomer(_ item: String) throws -> Bool {
    try !database.rows("select 1 from vanished where item = ? and newcomer is not null", item) { _ in }.isEmpty
  }

  struct Replaced: Equatable {
    let old: String
    let new: String
    let catalogs: [String]
    let offline: Bool
  }
  /// The pairs about which everything is known: the old one stays with its catalogue, and the new one lies beside.
  func replaced() throws -> [Replaced] {
    try database.rows(
      "select item, newcomer, reason, offline from vanished where landed = 1 and reason is not null order by at, item"
    ) { row -> Replaced? in
      guard let old = row.text(0), let new = row.text(1), let reason = row.data(2),
        case .inUse(let catalogs) = try JSONDecoder().decode(Reason.self, from: reason)
      else { return nil }
      return Replaced(old: old, new: new, catalogs: catalogs, offline: row.int(3) == 1)
    }.compactMap { $0 }
  }
  func told(replaced old: String) throws {
    try database.run("update vanished set newcomer = null, landed = 0, at = 0 where item = ?", old)
  }
  /// Everything has been said about these.
  func sweep(now: Date) throws {
    try database.run(
      "delete from vanished where owed = 0 and reason is not null and newcomer is null and at < ?",
      now.timeIntervalSince1970 - Self.replacing)
  }

  // «Повернути» at a notice ------------------------------------------------------------------------

  static let partiesTable = """
    create table if not exists parties(
      party text primary key, at real not null, body blob not null, wanted integer not null default 0
    ) without rowid
    """

  /// What went together, for the notice about it. The trash of Soty holds it for a week, and no longer is it of use.
  func remember(_ party: Deletions.Gone) throws {
    try database.transaction {
      try database.run("delete from parties where at < ?", party.at - SpaceFolder.trash)
      try database.run(
        "insert into parties(party, at, body) values(?, ?, ?) on conflict(party) do nothing", party.group, party.at,
        try JSONEncoder().encode(party))
    }
  }
  /// The person has pressed «Повернути». The extension does it, as soon as there is a connection. False: nobody
  /// remembers it any more, and it can only be looked for in the trash of Soty.
  func wantBack(party group: String) throws -> Bool {
    try database.transaction {
      try database.run("update parties set wanted = 1 where party = ?", group)
      return try !database.rows("select 1 from parties where party = ?", group) { _ in }.isEmpty
    }
  }
  func wantedBack() throws -> [Deletions.Gone] {
    try database.rows("select body from parties where wanted = 1 order by at, party") { row in
      try row.data(0).map { try JSONDecoder().decode(Deletions.Gone.self, from: $0) }
    }.compactMap { $0 }
  }
  func forget(party group: String) throws { try database.run("delete from parties where party = ?", group) }

  // The trash of this Mac ----------------------------------------------------------------------------

  /// The trash of the folder shows what was thrown away here, and not what everybody else has. Two files of one name
  /// lie there under other names, which only this Mac knows. The row is kept too: Soty erases it after its seven days,
  /// and what lies here stays until the person empties the trash.
  func bin(_ row: SpaceItem, as name: String) throws {
    try database.run(
      """
      insert into bin values(?, ?, ?) on conflict(item) do update set name = excluded.name, body = excluded.body
      """, row.id, name, try JSONEncoder().encode(row))
  }
  func unbin(_ item: String) throws { try database.run("delete from bin where item = ?", item) }
  /// What was brought back in Soty, on another computer or in the browser, does not lie in this trash any more. Should
  /// it be erased one day, the system has to hear it. What was thrown away just now lies there, though the space has not
  /// heard of it yet. A folder that the person has taken out of another one there never lay in it by itself: only the
  /// question about it says that it is back, when nobody has heard the answer.
  func unbin(backIn mirror: Mirror) throws {
    var folders: Set<String> = []
    // At once, for there may be thousands. Then in this order: between the two questions the space may hear of the
    // deletion, and neither would say so.
    for item in try mirror.active(binned() + restoring()) where try !isLeaving(item) && mirror.isLive(item) {
      if try mirror.item(item)?.kind == .folder {
        folders.insert(item)
      } else {
        try unbin(item)
        try close("restore:\(item)")
      }
    }
    // Soty has erased it instead, and it has gone there anew: nobody asks for the old number any more.
    for item in try restoring() where try created("lost:\(item)") != nil { try close("restore:\(item)") }
    if folders.isEmpty { return }
    // What was erased may lie there under the number the folder had before.
    try seek(in: folders.reduce(into: []) { try $0.formUnion(former(of: $1)) }, mirror)
    for folder in folders {
      try unbin(folder)
      // It is answered. Left open, it would begin the search anew each time.
      try close("restore:\(folder)")
    }
  }
  func isLeaving(_ item: String) throws -> Bool {
    try !database.rows("select 1 from vanished where item = ? and reason is null", item) { _ in }.isEmpty
  }
  /// Its name in the trash; nil when it is not there.
  func nameInBin(_ item: String) throws -> String? {
    try database.rows("select name from bin where item = ?", item) { $0.text(0) }.first ?? nil
  }
  func inBin(_ item: String) throws -> SpaceItem? {
    try database.rows("select body from bin where item = ?", item) { row in
      try row.data(0).map { try JSONDecoder().decode(SpaceItem.self, from: $0) }
    }.first ?? nil
  }
  func binned() throws -> [String] {
    try database.rows("select item from bin order by item") { $0.text(0) }.compactMap { $0 }
  }

  // What is kept on this computer ------------------------------------------------------------------

  /// «Зберігати на комп'ютері» or not: a choice of this computer, and nobody else hears of it. A file without a choice
  /// of its own has that of its folder. The system is told by a number of its own, for the space has not changed.
  func pin(_ items: [String], keep: Bool) throws {
    try database.transaction {
      let next = try pins() + 1
      for item in items {
        try database.run(
          "insert into pins values(?, ?, ?) on conflict(item) do update set keep = excluded.keep, at = excluded.at",
          item, keep ? 1 : 0, next)
      }
    }
  }
  /// How often something was chosen.
  func pins() throws -> Int {
    try database.rows("select max(at) from (select at from pins union all select at from stays)") { $0.int(0) }.first
      ?? 0
  }
  func pin(of item: String) throws -> (keep: Bool, at: Int)? {
    try database.rows("select keep, at from pins where item = ?", item) { ($0.int(0) == 1, $0.int(1)) }.first
  }
  /// Everything that was chosen after the choice of this number.
  func pinned(after at: Int) throws -> [String] {
    try database.rows("select item from pins where at > ? order by at, item", at) { $0.text(0) }.compactMap { $0 }
  }

  /// Files that lie on this disk, for the working set.
  func downloaded(after item: String, limit: Int) throws -> [String] {
    try database.rows("select item from bases where item > ? order by item limit ?", item, limit) { $0.text(0) }
      .compactMap { $0 }
  }

  /// Changes that wait for the server, without the deletions. A creation the system no longer asks about has no end of
  /// its own, and after a day it is not counted.
  /// `leaving`: what goes with its deletion, or with that of its folder, is not on its way any more.
  func waiting(now: Date, but leaving: Set<String> = []) throws -> Int {
    try database.rows(
      """
      select count(*) from intents where max(made_at, next_at) > ? and told = 0 and route not in (?, ?)
        and coalesce(item, json_extract(cast(body as text), '$.parent'), '') not in (select value from json_each(?))
      """, now.timeIntervalSince1970 - 86_400, Route.trash.rawValue, Route.restore.rawValue,
      String(decoding: try JSONEncoder().encode(leaving), as: UTF8.self)
    ) { $0.int(0) }.first ?? 0
  }

  /// The files of the space that somebody has changed, renamed or moved here, and the space does not know it.
  func changing() throws -> Set<String> {
    Set(
      try database.rows(
        "select distinct item from intents where item is not null and route not in (?, ?)", Route.trash.rawValue,
        Route.restore.rawValue
      ) { $0.text(0) }.compactMap { $0 })
  }
  /// The folder in which each of them lies here.
  func moved() throws -> [String: String] {
    let all = try database.rows(
      "select item, json_extract(cast(body as text), '$.parent') from intents where item is not null and route = ?",
      Route.update.rawValue
    ) { row in row.text(0).flatMap { item in row.text(1).map { (item, $0) } } }
    return Dictionary(all.compactMap { $0 }) { one, _ in one }
  }
}
