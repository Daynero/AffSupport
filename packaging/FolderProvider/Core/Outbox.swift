import Foundation

/// What this computer has not told the server yet, and which version of each file lies on its disk. Neither can be
/// asked from anybody, so this is a file of its own: a new list, an expired cursor and a rebuilt mirror never
/// touch it, and a version this program does not know is left alone.
///
/// When the file itself is ruined, the system still offers every file that was not sent. What is lost for good is
/// which version lay under a change, and nobody may guess it: see `base(of:)`.
final class Outbox {
  static let version = 1
  static func file(in folder: URL) -> URL { folder.appendingPathComponent("outbox.sqlite") }

  /// Written by a newer Soty: this one must be updated before it sends anything.
  struct UnknownVersion: Error, Equatable {
    let version: Int
  }

  enum Route: String {
    case folder = "/folders"
    case update = "/items/update"
    case upload = "/uploads"
    case trash = "/items/trash"
    case restore = "/items/restore"
  }

  /// One action of the person, on the disk before the first attempt.
  struct Intent: Equatable {
    let key: String
    let route: Route
    let op: String
    /// The request, byte for byte the same at every attempt: under one `op` the server takes one content only.
    let body: Data
    let item: String?
    let epoch: String
    let madeAt: Date
    /// Refusals that count.
    let refusals: Int
    /// Not before this moment.
    let nextAt: Date
    /// The person sees an error at the file.
    let isTold: Bool
  }

  /// After as many the person is told, and then it is tried once an hour.
  static let mostRefusals = 10
  static let hour: TimeInterval = 3600
  /// The server remembers an `op` no longer than this.
  static let memory: TimeInterval = 30 * 86_400

  /// The other parts of the outbox have files of their own.
  let database: Database

  init(folder: URL) throws {
    let file = Self.file(in: folder)
    switch try Database.content(of: file) {
    case .nothing, .version(Self.version): break
    case .version(let other): throw UnknownVersion(version: other)
    case .ruined: try Database.setAside(file)
    }
    database = try Database(file)
    try database.makeDurable()
    try database.transaction {
      try database.run(
        """
        create table if not exists intents(
          key text primary key, route text not null, op text not null, body blob not null, about text not null,
          item text, epoch text not null, made_at real not null, refusals integer not null default 0,
          waits integer not null default 0, renewals integer not null default 0, next_at real not null default 0,
          told integer not null default 0
        ) without rowid
        """)
      try database.run("create table if not exists bases(item text primary key, version text not null) without rowid")
      try database.run(
        """
        create table if not exists created(template text primary key, item text not null, at real not null)
        without rowid
        """)
      try database.run("create table if not exists uploads(op text primary key, id text not null) without rowid")
      try database.run("create table if not exists behind(item text primary key) without rowid")
      try database.run(Self.vanishedTable)
      try database.run(Self.unfinishedTable)
      try database.run(Self.partiesTable)
      try database.run("create table if not exists bin(item text primary key, name text, body blob) without rowid")
      try database.run(
        "create table if not exists pins(item text primary key, keep integer not null, at integer not null) without rowid")
      try database.run(Self.staysTable)
      try database.run(Self.roadsTable)
      try database.run(Self.unsaidTable)
      try database.run(Self.takenTable)
      try database.run(Self.soughtTable)
      try database.run(Self.guestsTable)
      try database.setVersion(Self.version)
    }
  }

  // Intents --------------------------------------------------------------------------------------

  /// The system names a new file by a number of its own, and by the same one when it asks again after a crash.
  static func creation(_ template: String) -> String { "create:\(template)" }

  /// The intent under `key`: the one that is there, or a new one with a random `op`, on the disk when this returns.
  /// `about` says what it is for, the `content_id` of a file or the new name and place. When that is another one, so
  /// is the intent.
  func intent(
    _ key: String, _ route: Route, about: String, item: String? = nil, epoch: String, now: Date,
    body: () throws -> Encodable
  ) throws -> Intent {
    try database.transaction {
      let same = try database.rows(
        "select 1 from intents where key = ? and about = ? and epoch = ?", key, about, epoch) { $0.int(0) }
      if !same.isEmpty, let intent = try intent(key) { return intent }
      let op = UUID().uuidString.lowercased()
      try database.run("delete from intents where key = ?", key)
      try database.run(
        "insert into intents(key, route, op, body, about, item, epoch, made_at) values(?, ?, ?, ?, ?, ?, ?, ?)",
        key, route.rawValue, op, try Self.request(try body(), op: op), about, item, epoch,
        now.timeIntervalSince1970)
      return try intent(key)!
    }
  }

  func intent(_ key: String) throws -> Intent? { try intents("where key = ?", key).first }

  /// What may be sent now, the oldest first. An intent of another history of the space is never sent: its bases
  /// and its folders mean nothing there.
  func due(epoch: String, now: Date) throws -> [Intent] {
    try intents("where epoch = ? and next_at <= ? order by made_at, key", epoch, now.timeIntervalSince1970)
  }

  /// For «Увійдіть у Soty» and for the window before a sign-out.
  func count() throws -> Int { try database.rows("select count(*) from intents") { $0.int(0) }.first ?? 0 }

  private func intents(_ which: String, _ values: SQLValue...) throws -> [Intent] {
    try database.rows(
      "select key, route, op, body, item, epoch, made_at, refusals, next_at, told from intents \(which)", all: values
    ) { row -> Intent? in
      guard let key = row.text(0), let route = row.text(1).flatMap({ Route(rawValue: $0) }), let op = row.text(2),
        let body = row.data(3), let epoch = row.text(5)
      else { return nil }
      return Intent(
        key: key, route: route, op: op, body: body, item: row.text(4), epoch: epoch,
        madeAt: Date(timeIntervalSince1970: row.double(6)), refusals: row.int(7),
        nextAt: Date(timeIntervalSince1970: row.double(8)), isTold: row.int(9) == 1)
    }.compactMap { $0 }
  }

  private static func request(_ body: Encodable, op: String) throws -> Data {
    guard var fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any] else {
      throw EncodingError.invalidValue(body, .init(codingPath: [], debugDescription: "Not an object"))
    }
    fields["op"] = op
    return try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes])
  }

  // How an attempt ends ---------------------------------------------------------------------------

  enum Next: Equatable {
    /// The same request at this moment.
    case again(Date)
    /// The person sees an error at the file. nil: nothing is repeated by itself.
    case tell(again: Date?)
    /// The same action under a new `op`.
    case anew(Intent)
    /// It is over, and the step says what happens to the file.
    case closed
    /// Not about this intent: the whole queue stands until the pass, the space or the program changes.
    case stop
  }

  /// The server did it. The number the system gave to a new file leads to its id from now on: the system may ask
  /// for the same creation again, and must get the same file.
  func done(_ key: String, item: String?, now: Date) throws {
    try database.transaction {
      if let item, key.hasPrefix(Self.creation("")) {
        try database.run(
          """
          insert into created values(?, ?, ?) on conflict(template) do update set item = excluded.item,
            at = excluded.at
          """,
          String(key.dropFirst(Self.creation("").count)), item, now.timeIntervalSince1970)
        // What was to go into that folder goes into this one, and it is the same wish. Were it another one, its answer
        // could be lost and the file would lie there twice.
        let again = Self.creation("lost:")
        if key.hasPrefix(again) {
          let old = String(key.dropFirst(again.count))
          try database.run(
            "update intents set about = ? || substr(about, ?) where route = ? and substr(about, 1, ?) = ?",
            "\(item)/", old.count + 2, Route.folder.rawValue, old.count + 1, "\(old)/")
          try database.run(
            "update intents set about = replace(about, ?, ?) where route = ?", " \(old)/", " \(item)/",
            Route.upload.rawValue)
        }
      }
      try database.run("delete from created where at < ?", now.timeIntervalSince1970 - Self.memory)
      try database.run("delete from intents where key = ?", key)
    }
  }
  /// The folder has come back into this one, which somebody else had made there.
  func done(_ key: String, asGuestIn folder: String, now: Date) throws {
    try database.run("insert or ignore into guests values(?)", folder)
    try done(key, item: folder, now: now)
  }
  /// By the old numbers.
  func goneAnew() throws -> [String] {
    try database.rows("select template from created where template like 'lost:%'") {
      $0.text(0).map { String($0.dropFirst("lost:".count)) }
    }.compactMap { $0 }
  }
  func created(_ template: String) throws -> String? {
    try database.rows("select item from created where template = ?", template) { $0.text(0) }.first ?? nil
  }

  func failed(_ key: String, _ error: Error, now: Date) throws -> Next {
    let verdict = Verdict.of(error)
    return try database.transaction {
      switch verdict.step {
      case .signIn, .removeFolder, .hold, .updateSoty, .rebuild, .anotherToken: return .stop
      case .sendAnew:
        // The lid was closed for a day. Twice in a row it would go round for ever.
        let renewals = try database.rows("select renewals from intents where key = ?", key) { $0.int(0) }.first
        if renewals == 0 { return .anew(try renew(key, now: now) { _ in }) }
        try close(key)
        return .tell(again: nil)
      case .needRoom:
        if verdict.closes { try close(key) } else { try tell(key, again: nil) }
        return .tell(again: nil)
      case .tellPerson where verdict.closes:
        try close(key)
        return .tell(again: nil)
      default: break
      }
      if verdict.closes {
        try close(key)
        return .closed
      }
      let counter = verdict.counts ? "refusals" : "waits"
      try database.run("update intents set \(counter) = \(counter) + 1 where key = ?", key)
      let tries = try database.rows("select \(counter) from intents where key = ?", key) { $0.int(0) }.first ?? 1
      if verdict.step == .tellPerson || (verdict.counts && tries >= Self.mostRefusals) {
        let next = now.addingTimeInterval(Self.hour)
        try tell(key, again: next)
        return .tell(again: next)
      }
      let next = now.addingTimeInterval(max(Self.pause(tries), (error as? Refusal)?.retryAfter ?? 0))
      try database.run("update intents set next_at = ? where key = ?", next.timeIntervalSince1970, key)
      return .again(next)
    }
  }

  /// 1, 2, 4 … 60 seconds.
  static func pause(_ tries: Int) -> TimeInterval { min(60, pow(2, Double(max(1, min(tries, 7)) - 1))) }

  /// The person pressed «Повторити» at one file, or an hour has gone and there may be room again.
  func retry(_ item: String? = nil) throws {
    let keys = item.map { [Self.creation($0), "content:\($0)", "update:\($0)", "restore:\($0)"] }
    for key in try keys ?? database.rows("select key from intents where told = 1", read: { $0.text(0) ?? "" }) {
      try retry(key: key)
    }
  }
  func retry(key: String) throws {
    try database.run("update intents set next_at = 0, told = 0, refusals = 0, waits = 0 where key = ?", key)
  }

  func close(_ key: String) throws { try database.run("delete from intents where key = ?", key) }

  private func tell(_ key: String, again: Date?) throws {
    let next = again ?? .distantFuture
    try database.run("update intents set told = 1, next_at = ? where key = ?", next.timeIntervalSince1970, key)
  }

  /// The server has taken something since, so what was refused before is not «in a row».
  func goesOn(_ key: String) throws {
    try database.run("update intents set refusals = 0, waits = 0 where key = ?", key)
  }

  /// The same wish in another folder, for its own is gone. `about` stays as the system asked: when it asks for the
  /// old folder again, it gets this intent and not a second file.
  func redirect(_ key: String, to parent: String, now: Date) throws -> Intent {
    try database.transaction { try renew(key, now: now, counts: false) { $0["parent"] = parent } }
  }

  private func renew(
    _ key: String, now: Date, counts: Bool = true, _ edit: (inout [String: Any]) -> Void
  ) throws -> Intent {
    guard let old = try intent(key), var fields = try JSONSerialization.jsonObject(with: old.body) as? [String: Any]
    else { throw Database.Failure(code: 0, message: "No such intent") }
    let op = UUID().uuidString.lowercased()
    edit(&fields)
    fields["op"] = op
    let body = try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes])
    try database.run(
      """
      update intents set op = ?, body = ?, made_at = ?, renewals = renewals + ?, refusals = 0, waits = 0,
        next_at = 0
      where key = ?
      """, op, body, now.timeIntervalSince1970, counts ? 1 : 0, key)
    return try intent(key)!
  }

  /// An intent the server may have forgotten: its `op` no longer protects from doing the same twice. Asked with a
  /// fresh journal in `mirror`. nil: somebody has changed the row since, and the old wish is dropped.
  func revived(_ intent: Intent, mirror: Mirror, now: Date) throws -> Intent? {
    guard now.timeIntervalSince(intent.madeAt) >= Self.memory else { return intent }
    return try database.transaction {
      switch intent.route {
      case .folder: return try renew(intent.key, now: now) { _ in }
      case .upload:
        let base = try intent.item.flatMap { try self.base(of: $0) }
        return try renew(intent.key, now: now) { $0["baseContentV"] = base }
      case .update:
        let asked = try JSONSerialization.jsonObject(with: intent.body) as? [String: Any]
        let item = try intent.item.flatMap { try mirror.item($0) }
        guard let item, item.metaV == asked?["baseMetaV"] as? Int else {
          try close(intent.key)
          return nil
        }
        return try renew(intent.key, now: now) { _ in }
      case .trash, .restore:
        // A month later nobody remembers what they threw away: the files return.
        try close(intent.key)
        return nil
      }
    }
  }

  // The version on the disk -----------------------------------------------------------------------

  /// What this computer holds, and never what the mirror says: the mirror already knows the version of somebody else
  /// while the person still edits the old one. nil → the file is sent without a base and the server lays it beside.
  /// The version of the mirror in its place would lay the old text over the new one, in silence.
  func base(of item: String) throws -> String? {
    try database.rows("select version from bases where item = ?", item) { $0.text(0) }.first ?? nil
  }
  /// With a version the disk and the space are the same, and so the space is not behind either.
  func setBase(of item: String, to version: String?) throws {
    guard let version else { return try database.run("delete from bases where item = ?", item) }
    try catchesUp(item)
    try database.run(
      "insert into bases values(?, ?) on conflict(item) do update set version = excluded.version", item, version)
  }

  /// The space has refused what was written last, and the file went to the trash without it. The system takes it for
  /// sent from then on: nobody but this list knows that the last content is on this disk only.
  func fallsBehind(_ item: String) throws { try database.run("insert or ignore into behind values(?)", item) }
  func isBehind(_ item: String) throws -> Bool {
    try !database.rows("select 1 from behind where item = ?", item) { _ in }.isEmpty
  }
  func behind() throws -> [String] { try database.rows("select item from behind") { $0.text(0) }.compactMap { $0 } }
  func catchesUp(_ item: String) throws { try database.run("delete from behind where item = ?", item) }
}

// What a person does in the folder, as intents ------------------------------------------------------

extension Outbox {
  func newFolder(_ template: String, in parent: String, named name: String, epoch: String, now: Date) throws -> Intent {
    let name = ItemName.forServer(name)
    return try intent(Self.creation(template), .folder, about: "\(parent)/\(name)", epoch: epoch, now: now) {
      NewFolder(parent: parent, name: name)
    }
  }

  func newFile(
    _ template: String, in parent: String, named name: String, content: FileContent, savedAt: String,
    mayAlreadyExist: Bool = false, epoch: String, now: Date
  ) throws -> Intent {
    let name = ItemName.forServer(name)
    return try intent(
      Self.creation(template), .upload, about: "\(content.id) \(parent)/\(name)", epoch: epoch, now: now
    ) {
      NewUpload(
        parent: parent, name: name, size: content.size, contentId: content.id, savedAt: savedAt,
        mayAlreadyExist: mayAlreadyExist ? true : nil)
    }
  }

  func newVersion(
    of item: SpaceItem, in parent: String, content: FileContent, savedAt: String, epoch: String, now: Date
  ) throws -> Intent {
    try intent("content:\(item.id)", .upload, about: content.id, item: item.id, epoch: epoch, now: now) {
      NewUpload(
        parent: parent, name: item.name, size: content.size, contentId: content.id, savedAt: savedAt,
        itemId: item.id, baseContentV: try base(of: item.id))
    }
  }

  /// A new name, a new place, or both; nil when neither is new.
  func change(_ item: SpaceItem, name: String?, parent: String?, epoch: String, now: Date) throws -> Intent? {
    let name = name.flatMap { ItemName.renamed(item, to: $0) }
    let parent = parent == item.parentId ? nil : parent
    guard name != nil || parent != nil else { return nil }
    return try intent(
      "update:\(item.id)", .update, about: "\(parent ?? "")/\(name ?? "")", item: item.id, epoch: epoch, now: now
    ) {
      ItemUpdate(id: item.id, name: name, parent: parent, baseMetaV: item.metaV)
    }
  }

  /// `part`: a large group goes in several requests. What the person has put back meanwhile makes it another wish,
  /// or the old request would throw it away after all.
  func trash(_ request: TrashRequest, part: Int = 0, now: Date) throws -> Intent {
    let about = ["\(request.confirmed ?? 0)"] + request.items.map(\.id)
    return try intent(
      "trash:\(request.group):\(part)", .trash, about: about.joined(separator: " "), epoch: request.epoch, now: now
    ) { request }
  }
  /// Has the server been asked to throw it away, with an answer that did not come?
  func mayBeGone(_ item: String) throws -> Bool {
    try !database.rows("select 1 from intents where route = ? and instr(about, ?) > 0", Route.trash.rawValue, item) {
      _ in
    }.isEmpty
  }
  /// The groups that are no more, for they were answered or have joined another one.
  func closeTrash(but groups: [String]) throws {
    let keys = try database.rows("select key from intents where route = ?", Route.trash.rawValue) { $0.text(0) }
    for case let key? in keys where !groups.contains(where: { key.hasPrefix("trash:\($0):") }) { try close(key) }
  }

  /// Out of the trash. `seq` is that of the row in it: thrown away and undone once more is another wish.
  func restore(_ item: SpaceItem, epoch: String, now: Date) throws -> Intent {
    try intent(
      "restore:\(item.id)", .restore, about: String(item.seq), item: item.id, epoch: epoch, now: now
    ) { ["ids": [item.id]] as [String: [String]] }
  }
  /// Nobody has heard yet how that ended.
  func restoring(_ item: String) throws -> Intent? { try intent("restore:\(item)") }
  func restoring() throws -> [String] {
    try intents("where route = ? and item is not null", Route.restore.rawValue).compactMap(\.item)
  }
  /// All that went under this name.
  func restore(group: String, epoch: String, now: Date) throws -> Intent {
    try intent("restore-group:\(group)", .restore, about: "", epoch: epoch, now: now) { ["group": group] }
  }
}
