import Foundation

/// The list of one space as this computer last heard it. All of it can be asked from the server again, so a file
/// this program does not understand is put aside and a new one begins. What cannot be asked again is in `Outbox`.
final class Mirror {
  static let version = 1
  /// The depth the server itself stops at.
  static let deepest = 1000
  /// By the version: while Soty is being updated, the old extension and the new app run side by side, and they must
  /// not put each other's file aside in turns.
  static func file(in folder: URL) -> URL { folder.appendingPathComponent("mirror-\(version).sqlite") }

  private let database: Database

  init(folder: URL) throws {
    let file = Self.file(in: folder)
    switch try Database.content(of: file) {
    case .nothing, .version(Self.version): break
    case .version, .ruined: try Database.setAside(file)
    }
    database = try Database(file)
    try database.makeDurable()
    try database.transaction {
      try database.run(
        """
        create table if not exists items(
          id text primary key, parent text, kind text, state text not null, seq integer not null,
          name_key text, body blob
        ) without rowid
        """)
      try database.run("create index if not exists items_by_parent on items(parent, state, id)")
      try database.run("create index if not exists items_by_seq on items(seq)")
      try database.run("create table if not exists facts(name text primary key, value text) without rowid")
      // The videos of the living catalogues.
      try database.run(
        """
        create table if not exists uses(catalog text not null, item text not null, primary key(catalog, item))
        without rowid
        """)
      try database.run("create index if not exists uses_by_item on uses(item)")
      try database.run(
        "create table if not exists touched(id text primary key, seq integer not null) without rowid")
      try database.setVersion(Self.version)
    }
  }

  // Facts about the space ------------------------------------------------------------------------

  private func fact(_ name: String) throws -> String? {
    try database.rows("select value from facts where name = ?", name) { $0.text(0) }.first ?? nil
  }
  private func set(_ name: String, _ value: String?) throws {
    try database.run(
      "insert into facts values(?, ?) on conflict(name) do update set value = excluded.value", name, value)
  }
  /// nil: there is no list yet.
  var cursor: Int? { get throws { try fact("cursor").flatMap(Int.init) } }
  var epoch: String? { get throws { try fact("epoch") } }
  var root: String? { get throws { try fact("root") } }
  var person: String? { get throws { try fact("person") } }
  /// The number the server knows this computer by.
  var device: String? { get throws { try fact("device") } }
  /// And the folder on this computer, when the list came: `rights` names it.
  var mount: String? { get throws { try fact("mount") } }
  var mayDelete: Bool { get throws { try fact("mayDelete") == "true" } }

  /// A list leaves no marks of what has gone, so the changes can be told only from here on.
  var floor: Int { get throws { try fact("floor").flatMap(Int.init) ?? 0 } }

  func note(mayDelete: Bool) throws { try set("mayDelete", String(mayDelete)) }

  /// The greatest number the person can have seen in the folder; it only grows. It goes with a deletion, so that
  /// nobody throws away a change they never saw.
  var told: Int { get throws { try fact("told").flatMap(Int.init) ?? 0 } }
  func tell(_ seq: Int) throws {
    try database.transaction { if seq > (try told) { try set("told", String(seq)) } }
  }

  // The journal ----------------------------------------------------------------------------------

  enum Applied: Equatable {
    /// The cursor stands on the new number.
    case applied
    /// Nothing new.
    case known
    /// Something between the cursor and this message is missing: ask the journal from the cursor.
    case gap
    /// The numbers are of another history of the space.
    case otherEpoch
    case noList
  }

  /// A signal, a page of the journal, or the answer to a change of our own. `items` is nil when the message does
  /// not bring them all.
  func apply(epoch: String, prev: Int, seq: Int, items: [SpaceRow]?) throws -> Applied {
    try apply(epoch: epoch, prev: prev, seq: seq, items: items ?? [], complete: items != nil)
  }
  func apply(epoch: String, prev: Int, seq: Int, items: [SpaceRow], complete: Bool) throws -> Applied {
    try database.transaction {
      guard let cursor = try cursor else { return .noList }
      guard try self.epoch == epoch else { return .otherEpoch }
      guard seq > cursor else { return .known }
      // A newer state of a row does no harm even when its neighbours are still missing.
      for row in items { try store(row, cursor: cursor) }
      guard complete, cursor >= prev else { return .gap }
      try set("cursor", String(seq))
      return .applied
    }
  }

  /// No row is newer than the cursor. Otherwise something before that row is missing, and may have erased another one.
  var isWhole: Bool {
    get throws {
      try database.rows("select 1 from items where seq > ? limit 1", try cursor ?? 0) { _ in }.isEmpty
    }
  }

  /// The new list is the truth: a row that is not in it was erased. Only what is newer than the list stays.
  ///
  /// False when another process of Soty has a later one already: the cursor never goes back.
  @discardableResult
  func replace(with rows: [SpaceRow], from page: ListPage) throws -> Bool {
    try database.transaction {
      let sameHistory = try epoch == page.epoch
      if sameHistory, let cursor = try cursor, cursor > page.cursor { return false }
      try database.run("delete from items where seq <= ? or ?", page.cursor, sameHistory ? 0 : 1)
      try database.run("delete from uses where catalog not in (select id from items)")
      if !sameHistory { try set("told", nil) }
      for row in rows { try store(row, cursor: nil) }
      try set("epoch", page.epoch)
      try set("root", page.rootId)
      try set("person", page.person)
      try set("device", page.device)
      try set("mount", page.mountId)
      try note(mayDelete: page.mayDelete)
      try set("cursor", String(page.cursor))
      try set("floor", String(page.cursor))
      return true
    }
  }

  /// After the files on the disk were put aside: the folder is built anew, and nothing of the old list may be
  /// taken for the new one.
  func startOver() throws {
    try database.transaction {
      for table in ["items", "uses", "touched", "facts"] { try database.run("delete from \(table)") }
    }
  }

  private func store(_ row: SpaceRow, cursor: Int?) throws {
    let known = try database.rows("select seq from items where id = ?", row.id) { $0.int(0) }.first
    // The journal is behind us and never named this row: it was erased, and a late answer brings its ghost.
    if known == nil, let cursor, row.seq <= cursor { return }
    if let known, known > row.seq { return }
    let old = try link(row.id)
    switch row {
    case .item(let item):
      try database.run(
        """
        insert into items values(?, ?, ?, ?, ?, ?, ?) on conflict(id) do update set parent = excluded.parent,
          kind = excluded.kind, state = excluded.state, seq = excluded.seq, name_key = excluded.name_key,
          body = excluded.body
        """,
        item.id, item.parentId, item.kind.rawValue, item.state.rawValue, item.seq, ItemName.key(item.name),
        try JSONEncoder().encode(item))
    case .gone(let id, let seq):
      // The mark stays: the system asks what has gone since it last looked. So does the parent, which leads from
      // an erased folder to the nearest one that is alive.
      try database.run(
        """
        insert into items(id, state, seq) values(?, 'gone', ?) on conflict(id) do update set
          state = 'gone', seq = excluded.seq, name_key = null, body = null
        """, id, seq)
    }
    try spread(row, old: old)
  }

  /// What the Finder shows at a video, and the number it names before a folder is deleted, come from the catalogues,
  /// and a catalogue has a row of its own. So when that one changes, its videos and all the folders above it are new
  /// for the system too, and when a folder moves, so are those above it.
  private func spread(_ row: SpaceRow, old: Link?) throws {
    let new = try link(row.id)
    var near = Set<String>()
    switch new?.kind.flatMap(SpaceItem.Kind.init) {
    case .catalog?:
      near.formUnion(
        try database.rows("select item from uses where catalog = ?", row.id) { $0.text(0) }.compactMap { $0 })
      try database.run("delete from uses where catalog = ?", row.id)
      if case .item(let item) = row, item.state == .active {
        for video in item.uses ?? [] {
          try database.run("insert or ignore into uses values(?, ?)", item.id, video)
          near.insert(video)
        }
      }
    case .folder? where old?.parent != new?.parent || old?.state != new?.state: break
    default: return
    }
    for parent in Set([old?.parent, new?.parent].compactMap { $0 }) {
      var place: String? = parent
      for _ in 0..<Self.deepest {
        guard let folder = place, near.insert(folder).inserted else { break }
        place = try link(folder)?.parent
      }
    }
    for id in near {
      try database.run(
        "insert into touched values(?, ?) on conflict(id) do update set seq = max(seq, excluded.seq)", id, row.seq)
    }
  }

  // Questions ------------------------------------------------------------------------------------

  private static func item(_ row: SQLRow) throws -> SpaceItem? {
    try row.data(0).map { try JSONDecoder().decode(SpaceItem.self, from: $0) }
  }
  func item(_ id: String) throws -> SpaceItem? {
    try database.rows("select body from items where id = ?", id, read: Self.item).first ?? nil
  }
  func children(of folder: String, after: String = "", limit: Int) throws -> [SpaceItem] {
    try database.rows(
      "select body from items where parent = ? and state = 'active' and id > ? order by id limit ?",
      folder, after, limit, read: Self.item
    ).compactMap { $0 }
  }
  func child(of folder: String, named name: String) throws -> SpaceItem? {
    try database.rows(
      "select body from items where parent = ? and state = 'active' and name_key = ? order by id limit 1",
      folder, ItemName.key(name), read: Self.item
    ).first ?? nil
  }

  /// The same for a name as it lies on this disk, where the file of a catalogue has its ending.
  func child(of folder: String, onDisk name: String) throws -> SpaceItem? {
    let name = ItemName.forServer(name)
    let sheet = CatalogFile.inSoty(name)
    if sheet != name, let row = try child(of: folder, named: sheet), row.kind == .catalog { return row }
    return try child(of: folder, named: name)
  }

  /// What has changed since the system last asked, with the number to ask from next time. Not past the cursor: a row
  /// can come before its neighbours, and the system would step over them.
  func changes(after seq: Int, limit: Int) throws -> [SpaceRow] {
    try news(after: seq, limit: limit).map { $0.row }
  }
  func news(after seq: Int, limit: Int) throws -> [(row: SpaceRow, mark: Int)] {
    guard let cursor = try cursor else { return [] }
    return try database.rows(
      """
      select i.body, i.id, i.seq, max(i.seq, coalesce(t.seq, 0)) as mark from items i left join touched t on t.id = i.id
      where (i.seq > ?1 or i.id in (select id from touched where seq > ?1)) and mark <= ?2 and i.seq <= ?2
      order by mark, i.id limit ?3
      """, seq, cursor, limit
    ) { row in
      (try Self.item(row).map(SpaceRow.item) ?? .gone(id: row.text(1) ?? "", seq: row.int(2)), row.int(3))
    }
  }

  /// The version of everything that is shown at a row beside its content.
  func mark(of id: String) throws -> Int {
    try database.rows(
      "select max(i.seq, coalesce(t.seq, 0)) from items i left join touched t on t.id = i.id where i.id = ?", id
    ) { $0.int(0) }.first ?? 0
  }

  /// Of its last change, also when that has erased it.
  func seq(of id: String) throws -> Int {
    try database.rows("select seq from items where id = ?", id) { $0.int(0) }.first ?? 0
  }
  /// Those of which the list says nothing, not even that they were erased.
  func unnamed(_ ids: [String]) throws -> [String] {
    try database.rows(
      "select value from json_each(?) where value not in (select id from items)",
      String(decoding: try JSONEncoder().encode(ids), as: UTF8.self)
    ) { $0.text(0) }.compactMap { $0 }
  }
  /// Those that are not in the trash themselves. A folder above them may be.
  func active(_ ids: [String]) throws -> [String] {
    try database.rows(
      "select id from items where state = 'active' and id in (select value from json_each(?))",
      String(decoding: try JSONEncoder().encode(ids), as: UTF8.self)
    ) { $0.text(0) }.compactMap { $0 }
  }

  // Catalogues -------------------------------------------------------------------------------------

  /// The living catalogues that stand on this video.
  func holders(of video: String) throws -> [SpaceItem] {
    try database.rows(
      "select i.body from uses u join items i on i.id = u.catalog where u.item = ? order by i.name_key, i.id", video,
      read: Self.item
    ).compactMap { $0 }
  }
  /// How many living catalogues lie in a folder at any depth, and the first two by name.
  func catalogs(in folder: String) throws -> (count: Int, first: [SpaceItem]) {
    let found = try database.rows(
      """
      with recursive inside(id) as (select ?1 union select i.id from items i join inside on i.parent = inside.id
        where i.state = 'active' and i.kind = 'folder')
      select i.body, count(*) over () from items i join inside on i.parent = inside.id
      where i.state = 'active' and i.kind = 'catalog' order by i.name_key, i.id limit 2
      """, folder
    ) { (try Self.item($0), $0.int(1)) }
    return (found.first?.1 ?? 0, found.compactMap { $0.0 })
  }

  private struct Link {
    let parent: String?
    let kind: String?
    let state: String
  }
  private func link(_ id: String) throws -> Link? {
    try database.rows("select parent, kind, state from items where id = ?", id) {
      Link(parent: $0.text(0), kind: $0.text(1), state: $0.text(2) ?? "")
    }.first
  }

  /// The row and every folder it lay in, from the inside out, also when they were erased.
  func way(_ id: String) throws -> [String] {
    var places = [id]
    while places.count < Self.deepest, let next = try link(places.last!)?.parent { places.append(next) }
    return places
  }

  /// Is it in the folder: neither it nor anything above it is in the trash.
  func isLive(_ id: String) throws -> Bool {
    guard let root = try root else { return false }
    var place = id
    for _ in 0..<Self.deepest {
      if place == root { return true }
      guard let link = try link(place), link.state == "active", let parent = link.parent else { return false }
      place = parent
    }
    return false
  }

  /// Where a file goes when its folder is gone: the nearest folder above that is alive, or the root. `heir`: the number
  /// that a folder has now.
  func nearestLive(_ folder: String, heir: (String) throws -> String = { $0 }) throws -> String? {
    guard let root = try root else { return nil }
    var place = folder
    for _ in 0..<Self.deepest {
      place = try heir(place)
      if place == root { return root }
      guard let link = try link(place) else { return root }
      if link.kind == SpaceItem.Kind.folder.rawValue, try isLive(place) { return place }
      guard let parent = link.parent else { return root }
      place = parent
    }
    return root
  }

  // For the question before many files are deleted -------------------------------------------------

  private static let liveFolders = """
    live(id) as (select ?1 union select i.id from items i join live on i.parent = live.id
      where i.state = 'active' and i.kind = 'folder')
    """

  /// Files, not folders and not catalogues: those stay whatever is deleted.
  func fileCount() throws -> Int {
    try database.rows(
      """
      with recursive \(Self.liveFolders)
      select count(*) from items i join live on i.parent = live.id where i.state = 'active' and i.kind = 'file'
      """, try root
    ) { $0.int(0) }.first ?? 0
  }

  /// How many files leave the space together with `ids`. One that lay deep in several of them is one file, and the
  /// videos of the catalogues stay.
  func files(leavingWith ids: [String]) throws -> Int {
    try database.rows(
      """
      with recursive \(Self.liveFolders),
        named(id) as (select value from json_each(?2)),
        lost(id) as (select named.id from named join live on live.id = named.id
          union select i.id from items i join lost on i.parent = lost.id
          where i.state = 'active' and i.kind = 'folder')
      select count(*) from items i where i.state = 'active' and i.kind = 'file' and (
        i.parent in (select id from lost)
        or (i.id in (select id from named) and i.parent in (select id from live)))
        and not exists (select 1 from uses u where u.item = i.id)
      """, try root, String(decoding: try JSONEncoder().encode(ids), as: UTF8.self)
    ) { $0.int(0) }.first ?? 0
  }

  /// `ids` with all that lies in them: a folder is deleted as one row, and the system names every file of it.
  func inside(_ ids: Set<String>, alsoErased: Bool = false) throws -> Set<String> {
    if ids.isEmpty { return [] }
    return Set(
      try database.rows(
        """
        with recursive inside(id) as (select value from json_each(?1)
          union select i.id from items i join inside on i.parent = inside.id where i.state = 'active' or ?2)
        select id from inside
        """, String(decoding: try JSONEncoder().encode(ids), as: UTF8.self), alsoErased ? 1 : 0
      ) { $0.text(0) }.compactMap { $0 })
  }

  /// The same for each of `tops` by itself.
  func files(ofEach tops: Set<String>) throws -> [String: Int] {
    var files: [String: Int] = [:]
    for id in tops {
      files[id] = try item(id)?.kind == .file ? (holders(of: id).isEmpty ? 1 : 0) : self.files(leavingWith: [id])
    }
    return files
  }

  /// The catalogues that stay behind with their videos when `ids` are deleted.
  func catalogs(leavingWith ids: [String]) throws -> Int {
    try database.rows(
      """
      with recursive inside(id) as (select value from json_each(?1) union select i.id from items i
        join inside on i.parent = inside.id where i.state = 'active' and i.kind = 'folder')
      select count(*) from items c where c.kind = 'catalog' and c.state = 'active' and (
        c.parent in (select id from inside) or exists (select 1 from uses u where u.catalog = c.id and u.item in (select value from json_each(?1))))
      """, String(decoding: try JSONEncoder().encode(ids), as: UTF8.self)
    ) { $0.int(0) }.first ?? 0
  }

  /// Has the person brought all of it so lately that they may take it away without the right to delete?
  func mayTakeAway(_ ids: [String], now: Date) throws -> Bool {
    let until = try tops(of: ids).map { try item($0)?.mayTrashUntil ?? 0 }.min() ?? 0
    return Double(until) > now.timeIntervalSince1970 * 1000
  }

  /// The name of the folder all of it was in, or of the folder itself when that is what was deleted. `gone` has left
  /// already.
  func commonFolder(of ids: [String], gone: [String] = []) throws -> SpaceItem? {
    let tops = try tops(of: ids).union(gone).compactMap { try item($0) }
    if tops.count == 1, tops[0].kind == .folder { return tops[0] }
    let parents = Set(tops.compactMap(\.parentId))
    return try parents.count == 1 ? item(parents.first!) : nil
  }

  /// `ids` that are still in the space, without what lies in another one of them: a folder goes as one row.
  func tops(of ids: [String]) throws -> Set<String> {
    let named = Set(ids)
    var tops = Set<String>()
    for id in named where try isLive(id) {
      var above = try link(id)?.parent
      while let place = above, !named.contains(place) { above = try link(place)?.parent }
      if above == nil { tops.insert(id) }
    }
    return tops
  }
}
