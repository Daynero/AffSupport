import Foundation

/// A file the space does not have as it lies here.
struct Unsent: Equatable {
  let item: String
  /// That of its row in the window; nil when nobody has refused it and it waits for its turn.
  let code: String?
  /// When it was refused first, or when its turn began.
  let since: Date
  /// It was tried, or not even asked about, and nothing has gone since.
  var isPutOff = false
}

extension SpaceFolder {
  /// The row at a file ends when the file has been sent, however long that takes. Only a file that is not in the
  /// folder any more has nobody to ask about it again, and its row ends here.
  func forgetGone() async throws {
    var places: [String: URL?] = [:]
    var gone: [Board.Problem] = []
    for row in try board.state().problems {
      if try await isGone(row.item, in: row.parent, named: row.name, &places) { gone.append(row) }
    }
    if gone.isEmpty { return }
    // One that was refused once more in this moment is another row.
    try board.change { state in state.problems.removeAll { gone.contains($0) } }
  }

  /// All that is known here. `pending`: the list of the system with the time each file was first seen in it. It has
  /// no file that has never been sent, and the queue has none that the system has not asked about yet.
  func unsent(pending: [String: Date], in places: [String: String] = [:]) async throws -> [Unsent] {
    try await forgetGone()
    // A deletion that was refused has a row too, and its file is in the space.
    let leaving = try self.leaving(places)
    let rows = try board.state().problems.filter { !leaving.contains($0.item) }
    var all = rows.map { Unsent(item: $0.item, code: $0.code, since: Date(timeIntervalSince1970: $0.since ?? $0.at)) }
    for file in try await uploading(but: leaving, rows) {
      all.append(.init(item: file.item, code: nil, since: file.since, isPutOff: file.isPutOff))
    }
    let known = Set(all.map(\.item))
    for (item, since) in pending.sorted(by: { $0.key < $1.key }) where !known.contains(item) && !leaving.contains(item) {
      all.append(.init(item: item, code: nil, since: since, isPutOff: true))
    }
    return all
  }

  /// All that is being deleted, or waits for the answer of the person. `places`: the folder in which the system has a
  /// file or a folder. What was taken out of a folder before that was deleted stays with all that lies in it, though
  /// the space has not heard of it.
  func leaving(_ places: [String: String] = [:]) throws -> Set<String> {
    let named = Set(try deletions.entries().values.flatMap { $0 })
    let all = try mirror.inside(named)
    if !places.keys.contains(where: all.contains) { return all }
    var known = Dictionary(uniqueKeysWithValues: named.map { ($0, true) })
    func leaves(_ id: String) throws -> Bool {
      if let known = known[id] { return known }
      // Two folders that lie in each other have an end.
      known[id] = true
      let folder = try places[id] ?? mirror.item(id)?.parentId ?? ""
      let isLeaving = try all.contains(folder) && leaves(folder)
      known[id] = isLeaving
      return isLeaving
    }
    return try all.filter(leaves)
  }

  /// What left before the question that stands: «Повернути» brings it back from the trash of Soty too.
  func left() throws -> Set<String> {
    let gone = try deletions.entries().keys.flatMap { try deletions.gone(before: $0) }
    return try mirror.inside(Set(gone.flatMap { ($0.files ?? [:]).keys })).filter { try !mirror.isLive($0) }
  }

  /// The queue without what was refused (`rows`) and what does not lie in the folder any more.
  func uploading(but leaving: Set<String>, _ rows: [Board.Problem]) async throws -> [Outbox.Upload] {
    var all: [Outbox.Upload] = []
    var places: [String: URL?] = [:]
    var taken: Set<String> = []
    // As `Board.Problem.isOf`, once for all: thousands can be refused together.
    func key(_ parent: String, _ name: String) -> String { "\(parent)/\(ItemName.forServer(name))" }
    let refused = Set(rows.map(\.item))
    let refusedNames = Set(rows.compactMap { row in row.parent.map { key($0, row.name) } })
    for file in try outbox.uploads(now: world.clock()) where !leaving.contains(file.item) {
      if refused.contains(file.item) { continue }
      if let parent = file.parent {
        if leaving.contains(parent) || refusedNames.contains(key(parent, file.name)) { continue }
        // One file under two numbers.
        if !taken.insert("\(parent)/\(file.name)").inserted { continue }
        // It has come under another number.
        if let twin = try mirror.child(of: parent, named: file.name), !leaving.contains(twin.id) { continue }
        if try await isGone(file.item, in: parent, named: file.name, &places) { continue }
      } else if try !mirror.isLive(file.item) {
        continue
      }
      all.append(file)
    }
    return all
  }

  /// The uploads of files that are not in the folder any more, though the space has never had them so, by the key of
  /// their intent. A folder that is thrown away takes along what was on its way.
  func heldForNothing() async throws -> [(key: String, upload: String)] {
    // In a full space thousands are refused, and none of them has an upload.
    let open = try outbox.opened()
    if try open.isEmpty || mirror.root == nil { return [] }
    let leaving = try self.leaving(outbox.moved())
    var places: [String: URL?] = [:]
    var all: [(key: String, upload: String)] = []
    for file in try outbox.uploads(now: world.clock()) {
      guard let upload = open[file.key] else { continue }
      let isOver: Bool
      if let parent = file.parent {
        if leaving.contains(parent) {
          isOver = true
        } else {
          isOver = try await isGone(file.item, in: parent, named: file.name, &places)
        }
      } else {
        isOver = try leaving.contains(file.item) || !mirror.isLive(file.item)
      }
      if isOver { all.append((file.key, upload)) }
    }
    return all
  }

  /// Only what is certain: a file that cannot be seen at the moment may lie there all the same. `places`: every folder
  /// is looked for once.
  private func isGone(
    _ item: String, in parent: String?, named name: String, _ places: inout [String: URL?]
  ) async throws -> Bool {
    // Before there is a list nobody knows anything.
    guard let root = try mirror.root else { return false }
    guard let parent else {
      // What the space has goes with its deletion.
      if try mirror.isLive(item) { return false }
      guard await world.place(root) != nil else { return false }
      return await world.place(item) == nil
    }
    let folder: URL?
    if let known = places[parent] {
      folder = known
    } else {
      folder = await world.place(parent)
      places.updateValue(folder, forKey: parent)
    }
    guard let folder else { return try !mirror.isLive(parent) }
    if folder.pathComponents.contains(".Trash") { return true }
    return Stillness.isGone(ItemName.forServer(name), from: folder)
  }
}

extension Outbox {
  struct Upload: Equatable {
    let key: String
    let item: String
    /// Of a new file, which has no id to be found by.
    let parent: String?
    let name: String
    let since: Date
    let isPutOff: Bool
    /// Nobody has asked about it for a day, and it has no end of its own: `Outbox.waiting` does not count it either.
    let isForgotten: Bool
  }
  /// The files whose content the server does not have yet, also those that it has refused.
  func uploads(now: Date) throws -> [Upload] {
    try database.rows(
      "select key, item, body, made_at, refusals + waits, max(made_at, next_at) from intents where route = ? order by made_at, key",
      Route.upload.rawValue
    ) { row -> Upload? in
      guard let key = row.text(0) else { return nil }
      let (since, isPutOff) = (Date(timeIntervalSince1970: row.double(3)), row.int(4) > 0)
      let isForgotten = row.double(5) <= now.timeIntervalSince1970 - 86_400
      if let item = row.text(1) {
        return Upload(
          key: key, item: item, parent: nil, name: "", since: since, isPutOff: isPutOff, isForgotten: isForgotten)
      }
      let asked = try row.data(2).flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      guard let parent = asked?["parent"] as? String, let name = asked?["name"] as? String else { return nil }
      return Upload(
        key: key, item: String(key.dropFirst(Self.creation("").count)), parent: parent, name: name, since: since,
        isPutOff: isPutOff, isForgotten: isForgotten)
    }.compactMap { $0 }
  }
}
