import Foundation

/// One file or folder that a person has just deleted from the folder.
struct Vanished: Equatable {
  let id: String
  /// The greatest number the person can have seen then (`Mirror.told`).
  let seen: Int
  /// The version that lay on this disk.
  let baseContentV: String?
}

/// Deletions wait here, on the disk, until it is clear that they were meant.
///
/// What vanishes in one go is a group. A small group is sent by itself. For a large one the person is asked, and
/// until they answer nothing of it reaches the server: a wrong `rm` would otherwise take the files of everybody.
///
/// A group is a file to which lines are only added, each of them flushed before anybody is told. So whatever
/// happens, the file says at least what has been promised. A file that cannot be read deletes nothing.
///
/// Once a question stands, only the person takes it away, or the last of its files does by coming back or by
/// being deleted by somebody else. The size of a group is measured one time: the space may grow or shrink while the
/// question is open, and a group that was a third of it must not become a small one and leave without an answer.
final class Deletions {
  /// After the last file, before a group is taken for complete. The system hands over 500 files of one selection as
  /// 500 calls, and up to 1.6 s were measured between two of them. A slower Mac would need more than two seconds,
  /// and one action cut in two is two small groups, which leave without a question.
  static let quiet: TimeInterval = 3

  /// More than fifty files, or a third of the space and at least ten.
  static func isMany(_ files: Int, of all: Int) -> Bool { files > 50 || (files >= 10 && files * 3 >= all) }

  enum Stage: Equatable {
    /// More may come, or there is no list of the space to count with.
    case wait
    /// The question with this number. The answer has to name it.
    case ask(files: Int)
    /// To `/items/trash`, then `finish`.
    case send(TrashRequest)
    /// The files return to the folder from the mirror, then `finish`. The server hears nothing.
    case putBack([String])
    /// The group cannot be read: nothing of it is deleted. The folder is shown anew from the mirror, then `finish`.
    case unreadable
  }
  enum Answer: String, Codable { case delete, putBack }

  private enum Line: Codable {
    /// `all`: how many files the space had before the first of these vanished. It never changes.
    case opened(version: Int, epoch: String, all: Int)
    case vanished(id: String, seen: Int, base: String?, at: TimeInterval)
    /// There is a question from now on.
    case asked
    /// The server counts for itself, and the person has to agree to its number. `own` is ours of that moment.
    case serverAsked(files: Int, own: Int)
    /// One line for the whole group. `files` is what the person saw, nil when nobody was asked.
    case answered(Answer, files: Int?, entries: Int)
    /// It lies in its place again: the person has undone the deletion.
    case returned(id: String)
  }

  private struct Group {
    var epoch: String?
    var all = 0
    var vanished: [Vanished] = []
    var last: TimeInterval = 0
    var isAsked = false
    var byServer: (files: Int, own: Int)?
    var answer: (answer: Answer, files: Int?)?
    var isUnreadable = false
    /// How much of the file is in here.
    var length = 0

    var ids: [String] { vanished.map(\.id) }

    mutating func read(_ bytes: Data) {
      length += bytes.count
      // A line without its end was cut off in the middle.
      guard bytes.last == 0x0a else { return isUnreadable = true }
      for text in bytes.dropLast().split(separator: 0x0a, omittingEmptySubsequences: false) {
        guard let line = try? JSONDecoder().decode(Line.self, from: Data(text)), take(line) else {
          return isUnreadable = true
        }
      }
    }
    private mutating func take(_ line: Line) -> Bool {
      if case .opened(let version, let epoch, let all) = line {
        guard self.epoch == nil, version == Deletions.version else { return false }
        (self.epoch, self.all) = (epoch, all)
        return true
      }
      guard epoch != nil else { return false }
      switch line {
      case .opened: return false
      case .vanished(let id, let seen, let base, let at):
        vanished.append(Vanished(id: id, seen: seen, baseContentV: base))
        last = at
      case .asked: isAsked = true
      case .serverAsked(let files, let own): (isAsked, byServer, answer) = (true, (files, own), nil)
      case .answered(let answer, let files, let entries):
        // The answer is about as many entries as there are: one that was lost makes it another question.
        guard entries == vanished.count else { return false }
        self.answer = (answer, files)
      case .returned(let id): vanished.removeAll { $0.id == id }
      }
      return true
    }
  }

  private static let version = 1
  private let folder: URL
  private let mirror: Mirror
  private let flush: Durable.Flush
  private var groups: [String: Group] = [:]

  init(folder: URL, mirror: Mirror, flush: @escaping Durable.Flush = Durable.flush) throws {
    (self.folder, self.mirror, self.flush) = (folder, mirror, flush)
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  }

  /// On the disk when this returns. When it throws, the system must not hear that the deletion was taken.
  ///
  /// Meanwhile the system asks for the same deletion again and again; that is not a new one.
  func add(_ vanished: [Vanished], now: Date) throws {
    try locked {
      let known = Set(groups.values.flatMap(\.ids))
      let new = vanished.filter { !known.contains($0.id) }
      guard !new.isEmpty else { return }
      var lines = new.map {
        Line.vanished(id: $0.id, seen: $0.seen, base: $0.baseContentV, at: now.timeIntervalSince1970)
      }
      let open = groups.first { _, group in
        !group.isUnreadable && group.answer == nil && (group.isAsked || !Self.isOver(group, now: now))
      }
      if open == nil {
        guard let epoch = try mirror.epoch else { throw NoList() }
        lines.insert(.opened(version: Self.version, epoch: epoch, all: try mirror.fileCount()), at: 0)
      }
      try write(lines, to: open?.key ?? UUID().uuidString.lowercased())
    }
  }
  struct NoList: Error {}

  /// The person has put these back themselves. The server must not hear of them.
  func returned(_ ids: Set<String>) throws {
    try locked {
      for (id, group) in groups where !group.isUnreadable {
        let back = group.ids.filter(ids.contains)
        if !back.isEmpty { try write(back.map { .returned(id: $0) }, to: id) }
      }
    }
  }

  /// It leaves within seconds, and nobody has to be asked first.
  func isOnItsWay(_ item: String, now: Date) throws -> Bool {
    try locked {
      for (id, group) in groups where group.ids.contains(item) {
        switch try stage(of: id, now: now) {
        case .wait, .send: return true
        default: return false
        }
      }
      return false
    }
  }

  /// What is in each group.
  func entries() throws -> [String: [String]] { try locked { groups.mapValues(\.ids) } }

  func stages(now: Date) throws -> [String: Stage] {
    try locked { try Dictionary(uniqueKeysWithValues: groups.keys.map { ($0, try stage(of: $0, now: now)) }) }
  }

  /// `shown` is the number in the question. When it is no longer the number, nothing is decided and the question
  /// comes back with the new one. To put back is always possible.
  func answer(_ answer: Answer, to id: String, shown: Int, now: Date) throws -> Stage {
    try locked {
      let stage = try stage(of: id, now: now)
      guard case .ask(let files) = stage, let group = groups[id] else { return stage }
      if answer == .delete && files != shown { return stage }
      try write([.answered(answer, files: shown, entries: group.vanished.count)], to: id)
      return try self.stage(of: id, now: now)
    }
  }

  /// `409 CONFIRM_MANY`: the server has deleted nothing. The question comes with its number, and so does the next
  /// request: were each side to keep its own count, they would ask the person in turns for ever.
  func serverAsks(_ id: String, _ refusal: Refusal) throws {
    try locked {
      guard let group = groups[id], !group.isUnreadable else { return }
      let own = try mirror.files(leavingWith: group.ids)
      try write([.serverAsked(files: refusal.details.files ?? own, own: own)], to: id)
    }
  }

  /// The server has the deletion, or the files are back.
  func finish(_ id: String) throws { try locked { try remove(id) } }

  /// The folder is switched off, removed, or its person signs out. Without an answer that is «Повернути».
  func folderLeaves() throws { try locked { try groups.keys.forEach(remove) } }

  // ----------------------------------------------------------------------------------------------

  private func stage(of id: String, now: Date) throws -> Stage {
    guard let group = groups[id], !group.isUnreadable, let epoch = group.epoch else { return .unreadable }
    // Without a list every group would look empty and small.
    guard try mirror.cursor != nil else { return .wait }
    // The numbers the person saw are of another history of the space.
    guard try mirror.epoch == epoch else { return .putBack(group.ids) }
    if group.vanished.isEmpty { return .putBack([]) }
    if let answer = group.answer {
      return answer.answer == .putBack ? .putBack(group.ids) : .send(try request(id, group, epoch: epoch))
    }
    // Nobody is asked about what they may not do. A few files are for the server to decide: what a person has just
    // brought they may take away again, and only the server knows whose it is.
    let mayAsk = try mirror.mayDelete || mirror.mayTakeAway(group.ids, now: now)
    if group.isAsked { return try mayAsk ? question(group) : .putBack(group.ids) }

    guard Self.isOver(group, now: now) else { return .wait }
    if Self.isMany(try mirror.files(leavingWith: group.ids), of: group.all) {
      guard mayAsk else { return .putBack(group.ids) }
      try write([.asked], to: id)
      return try question(groups[id]!)
    }
    try write([.answered(.delete, files: nil, entries: group.vanished.count)], to: id)
    return .send(try request(id, group, epoch: epoch))
  }

  private func question(_ group: Group) throws -> Stage {
    let own = try mirror.files(leavingWith: group.ids)
    if let server = group.byServer {
      let isEmpty = try mirror.tops(of: group.ids).isEmpty
      return isEmpty ? .putBack(group.ids) : .ask(files: server.files + max(0, own - server.own))
    }
    // Nothing of it is left to delete. Folders without files may be, and nobody has agreed to those.
    return own == 0 ? .putBack(group.ids) : .ask(files: own)
  }

  private func request(_ id: String, _ group: Group, epoch: String) throws -> TrashRequest {
    let tops = try mirror.tops(of: group.ids)
    return TrashRequest(
      epoch: epoch, group: id, confirmed: group.answer?.files,
      items: group.vanished.filter { tops.contains($0.id) }.map {
        .init(id: $0.id, seen: $0.seen, baseContentV: $0.baseContentV)
      })
  }

  /// A clock that was set back must not keep a group open for ever.
  private static func isOver(_ group: Group, now: Date) -> Bool {
    let since = now.timeIntervalSince1970 - group.last
    return since >= quiet || since < 0
  }

  private func file(_ id: String) -> URL { folder.appendingPathComponent("\(id).group") }

  private func write(_ lines: [Line], to id: String) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let bytes = try lines.reduce(into: Data()) { $0 += try encoder.encode($1) + Data([0x0a]) }
    try Durable.append(bytes, to: file(id), flush: flush)
    groups[id, default: Group()].read(bytes)
  }

  private func remove(_ id: String) throws {
    guard unlink(file(id).path) == 0 || errno == ENOENT else { throw Durable.Failure(step: "erase", code: errno) }
    groups[id] = nil
  }

  /// The extension writes down what vanished and the app asks the person, so each reads what the other has added.
  private func locked<T>(_ body: () throws -> T) throws -> T {
    try Durable.locked(folder.appendingPathComponent("lock")) {
      let ids = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        .filter { $0.hasSuffix(".group") }.map { String($0.dropLast(".group".count)) }
      groups = groups.filter { ids.contains($0.key) }
      for id in ids {
        var group = groups[id] ?? Group()
        let handle = try FileHandle(forReadingFrom: file(id))
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(group.length))
        let added = try handle.readToEnd() ?? Data()
        // An empty file was made and nothing was written into it.
        if !added.isEmpty || group.length == 0 { group.read(added) }
        groups[id] = group
      }
      return try body()
    }
  }
}
