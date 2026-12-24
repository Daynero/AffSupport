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
///
/// A pause proves nothing: on a busy Mac it can be longer than any number here, and one action comes in parts, each
/// of them small. So a group that has left without a question is remembered for `window`, and the next one is
/// measured together with it. The question then names all of it, and «Повернути» brings all of it back.
final class Deletions {
  /// After the last file, before a group is taken for complete. The system hands over 500 files of one selection as
  /// 500 calls, and up to 1.6 s were measured between two of them. A slower Mac would need more than two seconds,
  /// and one action cut in two is two small groups, which leave without a question.
  static let quiet: TimeInterval = 3
  /// So long a group that left without a question counts towards the next one.
  static let window: TimeInterval = 600

  /// More than fifty files, or a third of the space and at least ten.
  static func isMany(_ files: Int, of all: Int) -> Bool { files > 50 || (files >= 10 && files * 3 >= all) }

  enum Stage: Equatable {
    /// More may come, or there is no list of the space to count with.
    case wait
    /// The question with this number. The answer has to name it. `gone` of them are in the trash of Soty already.
    case ask(files: Int, gone: Int = 0)
    /// To `/items/trash`, then `finish`.
    case send(TrashRequest)
    /// The files return to the folder from the mirror, then `finish`: the server has not heard of them. `gone` has
    /// left before the question, and returns from the trash of Soty.
    case putBack([String], gone: [Gone] = [])
    /// The group cannot be read: nothing of it is deleted. The folder is shown anew from the mirror, then `finish`.
    case unreadable
  }
  enum Answer: String, Codable { case delete, putBack }

  /// What nobody was asked about.
  struct Gone: Codable, Equatable {
    /// The server knows it by this name.
    let group: String
    /// When the server took it, and before that when it was decided.
    var at: TimeInterval
    /// How many files the space had before.
    let all: Int
    /// How many files went with each row that was named; nil when that cannot be read any more.
    let files: [String: Int]?
  }

  private enum Line: Codable {
    /// `all`: how many files the space had before the first of these vanished. It never changes.
    case opened(version: Int, epoch: String, all: Int)
    case vanished(id: String, seen: Int, base: String?, at: TimeInterval)
    /// There is a question from now on, also about what has gone before it. The window no longer moves.
    case asked(gone: [Gone])
    /// The server counts for itself, and the person has to agree to its number. `own` is ours of that moment.
    case serverAsked(files: Int, own: Int, gone: [Gone])
    /// Nobody has to be asked. This line is on the disk before the server hears anything.
    case leaves(Gone, entries: Int)
    /// One line for the whole group. `files` is what the person saw.
    case answered(Answer, files: Int, entries: Int)
    /// The server has it. The group only counts towards the next one.
    case past(gone: [Gone])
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
    var answer: (answer: Answer, files: Int)?
    /// It has left without a question, or is about to.
    var leaves = false
    var isPast = false
    var gone: [Gone] = []
    var isUnreadable = false
    /// How much of the file is in here.
    var length = 0

    var ids: [String] { vanished.map(\.id) }
    var isDecided: Bool { answer != nil || leaves || isPast }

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
      case .asked(let gone): (isAsked, self.gone) = (true, gone)
      case .serverAsked(let files, let own, let gone):
        (isAsked, byServer, answer, leaves) = (true, (files, own), nil, false)
        self.gone = gone
      case .leaves(let gone, let entries):
        guard entries == vanished.count else { return false }
        (leaves, self.gone) = (true, [gone])
      case .answered(let answer, let files, let entries):
        // The answer is about as many entries as there are: one that was lost makes it another question.
        guard entries == vanished.count else { return false }
        self.answer = (answer, files)
      case .past(let gone): (isPast, vanished, self.gone) = (true, [], gone)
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
        !group.isUnreadable && !group.isDecided && (group.isAsked || !Self.isOver(group, now: now))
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
  func entries() throws -> [String: [String]] {
    try locked { groups.filter { !$0.value.isPast }.mapValues(\.ids) }
  }
  /// The same with the number the person can have seen then, the smaller one of two.
  func vanished() throws -> [String: Int] {
    try locked {
      let all = groups.values.filter { !$0.isPast }.flatMap(\.vanished)
      return Dictionary(all.map { ($0.id, $0.seen) }, uniquingKeysWith: min)
    }
  }
  /// What the question names beside its own entries.
  func gone(before id: String) throws -> [Gone] { try locked { groups[id]?.gone ?? [] } }

  /// How things stand. Nothing is decided here: `decide` does that, in one place and one after another, or a group
  /// could join a question while it is on its way to the server.
  func stages(now: Date) throws -> [String: Stage] { try locked { try current(now) } }

  /// Measures every group that is complete, once. All of them, in the order they came.
  func decide(now: Date) throws -> [(group: String, stage: Stage)] {
    try locked {
      for (id, group) in groups where group.isPast && !group.gone.contains(where: { Self.isFresh($0, now) }) {
        try remove(id)
      }
      let complete = groups.filter { _, group in
        !group.isUnreadable && !group.isDecided && !group.isAsked && Self.isOver(group, now: now)
      }
      for id in inOrder(Array(complete.keys)) { try measure(id, now: now) }
      let stages = try current(now)
      return inOrder(Array(stages.keys)).map { ($0, stages[$0]!) }
    }
  }

  /// `shown` is the number in the question. When it is no longer the number, nothing is decided and the question
  /// comes back with the new one. To put back is always possible.
  func answer(_ answer: Answer, to id: String, shown: Int, now: Date) throws -> Stage {
    try locked {
      let stage = try stage(of: id, now: now)
      guard case .ask(let files, _) = stage, let group = groups[id] else { return stage }
      if answer == .delete && files != shown { return stage }
      try write([.answered(answer, files: shown, entries: group.vanished.count)], to: id)
      return try self.stage(of: id, now: now)
    }
  }

  /// `409 CONFIRM_MANY`: the server has deleted nothing. The question comes with its number, and so does the next
  /// request: were each side to keep its own count, they would ask the person in turns for ever.
  func serverAsks(_ id: String, _ refusal: Refusal, now: Date) throws {
    try locked {
      guard let group = groups[id], !group.isUnreadable else { return }
      try join(id, recent(before: id, now)) { held, gone in
        let own = try self.mirror.files(leavingWith: held)
        let ours = own + (try self.count(gone))
        return .serverAsked(files: max(refusal.details.files ?? 0, ours), own: own, gone: gone)
      }
    }
  }

  /// The server has the deletion, or the files are back. After an answer the count begins at nothing, or every
  /// next file would bring the question again. What nobody was asked about is remembered.
  func finish(_ id: String, now: Date) throws {
    try locked {
      guard let group = groups[id] else { return }
      // It may have been fifty files as well as one: the next deletion is asked about, however small.
      if group.isUnreadable { return try replace(id, with: Gone(group: id, at: Self.time(now), all: 0, files: nil)) }
      if group.answer != nil { return try remove(id) }
      var gone = group.gone
      for n in gone.indices where gone[n].group == id { gone[n].at = Self.time(now) }
      gone.removeAll { !Self.isFresh($0, now) || $0.files.map { !$0.values.contains { $0 > 0 } } ?? false }
      try gone.isEmpty ? remove(id) : write([.past(gone: gone)], to: id)
    }
  }

  /// The folder is switched off, removed, or its person signs out. Without an answer that is «Повернути».
  func folderLeaves() throws { try locked { try groups.keys.forEach(remove) } }

  // ----------------------------------------------------------------------------------------------

  private func inOrder(_ ids: [String]) -> [String] {
    ids.sorted { (groups[$0]?.last ?? 0, $0) < (groups[$1]?.last ?? 0, $1) }
  }
  private func current(_ now: Date) throws -> [String: Stage] {
    let ids = groups.filter { !$0.value.isPast }.keys
    return try Dictionary(uniqueKeysWithValues: ids.map { ($0, try stage(of: $0, now: now)) })
  }

  private func stage(of id: String, now: Date) throws -> Stage {
    guard let group = groups[id], !group.isUnreadable, let epoch = group.epoch else { return .unreadable }
    // Without a list every group would look empty and small.
    guard try mirror.cursor != nil else { return .wait }
    // The numbers the person saw are of another history of the space.
    guard try mirror.epoch == epoch else { return .putBack(group.ids) }
    if group.answer?.answer == .putBack { return .putBack(group.ids, gone: group.gone) }
    if group.vanished.isEmpty { return .putBack([]) }
    if group.answer != nil || group.leaves { return .send(try request(id, group, epoch: epoch)) }
    guard group.isAsked else { return .wait }
    // Nobody is asked about what they may not do. A few files are for the server to decide: what a person has just
    // brought they may take away again, and only the server knows whose it is.
    let mayAsk = try mirror.mayDelete || mirror.mayTakeAway(group.ids, now: now)
    return try mayAsk ? question(group) : .putBack(group.ids)
  }

  private func measure(_ id: String, now: Date) throws {
    guard let group = groups[id], try mirror.cursor != nil, try mirror.epoch == group.epoch else { return }
    let before = recent(before: id, now)
    let gone = before.flatMap(\.gone)
    let held = group.ids + before.flatMap(\.vanished).map(\.id)
    let files = try mirror.files(leavingWith: held) + count(gone)
    let all = gone.min { $0.at < $1.at }?.all ?? group.all
    // Folders without files harm nobody.
    let isEmpty = try mirror.files(leavingWith: group.ids) == 0
    let isUnknown = gone.contains { $0.files == nil }
    if !isEmpty, Self.isMany(files, of: all) || isUnknown || before.contains(where: \.isQuestion) {
      return try join(id, before) { _, gone in .asked(gone: gone) }
    }
    let tops = try mirror.tops(of: group.ids)
    let own = Gone(group: id, at: Self.time(now), all: group.all, files: try mirror.files(ofEach: tops))
    try write([.leaves(own, entries: group.vanished.count)], to: id)
  }

  /// What belongs to the same action: the question that is there already, and what left without one within the window.
  private func recent(before id: String, _ now: Date) -> [Part] {
    groups.compactMap { other, group -> Part? in
      let isQuestion = group.isAsked && !group.isDecided
      let gone = group.gone.filter { isQuestion || Self.isFresh($0, now) }
      guard other != id, !group.isUnreadable, group.epoch == groups[id]?.epoch,
        isQuestion || !gone.isEmpty && (group.leaves || group.isPast)
      else { return nil }
      return Part(id: other, isQuestion: isQuestion, vanished: group.vanished, gone: gone)
    }.sorted { $0.id < $1.id }
  }
  private struct Part {
    let id: String
    let isQuestion: Bool
    let vanished: [Vanished]
    let gone: [Gone]
  }

  /// One line makes one question of all of it. What the server has not taken yet is held back with the rest; whether
  /// it has, nobody knows when the answer was lost, so it stays among what is to be restored too.
  private func join(
    _ id: String, _ before: [Part], _ line: (_ held: [String], _ gone: [Gone]) throws -> Line
  ) throws {
    guard let group = groups[id] else { return }
    let held = before.flatMap(\.vanished)
    let gone = group.gone.filter { $0.group != id } + before.flatMap(\.gone)
    let lines = held.map { Line.vanished(id: $0.id, seen: $0.seen, base: $0.baseContentV, at: group.last) }
    try write(lines + [line(group.ids + held.map(\.id), gone)], to: id)
    try before.map(\.id).forEach(remove)
  }

  private func question(_ group: Group) throws -> Stage {
    let own = try mirror.files(leavingWith: group.ids)
    let gone = try count(group.gone)
    if let server = group.byServer {
      let isEmpty = try mirror.tops(of: group.ids).isEmpty
      return isEmpty ? .putBack(group.ids) : .ask(files: server.files + max(0, own - server.own), gone: gone)
    }
    // Nothing of it is left to delete. Folders without files may be, and nobody has agreed to those.
    return own == 0 ? .putBack(group.ids) : .ask(files: own + gone, gone: gone)
  }
  /// How many of them are still in the trash: what has come back is no longer missing, and what is still in the
  /// folder is counted there.
  private func count(_ gone: [Gone]) throws -> Int {
    try gone.flatMap { $0.files ?? [:] }.reduce(0) { try mirror.isLive($1.key) ? $0 : $0 + $1.value }
  }

  private func request(_ id: String, _ group: Group, epoch: String) throws -> TrashRequest {
    let tops = try mirror.tops(of: group.ids)
    return TrashRequest(
      epoch: epoch, group: id, confirmed: group.answer?.files,
      items: group.vanished.filter { tops.contains($0.id) }.map {
        .init(id: $0.id, seen: $0.seen, baseContentV: $0.baseContentV)
      })
  }

  private static func time(_ date: Date) -> TimeInterval { date.timeIntervalSince1970 }
  /// A clock that was set back leaves it in the future, and that is not an old one.
  private static func isFresh(_ gone: Gone, _ now: Date) -> Bool { time(now) - gone.at < window }

  /// A clock that was set back must not keep a group open for ever.
  private static func isOver(_ group: Group, now: Date) -> Bool {
    let since = now.timeIntervalSince1970 - group.last
    return since >= quiet || since < 0
  }

  private func file(_ id: String) -> URL { folder.appendingPathComponent("\(id).group") }

  private func write(_ lines: [Line], to id: String) throws {
    let bytes = try Self.bytes(lines)
    try Durable.append(bytes, to: file(id), flush: flush)
    groups[id, default: Group()].read(bytes)
  }
  private static func bytes(_ lines: [Line]) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return try lines.reduce(into: Data()) { $0 += try encoder.encode($1) + Data([0x0a]) }
  }

  /// In the place of a group that cannot be read.
  private func replace(_ id: String, with gone: Gone) throws {
    guard let epoch = try mirror.epoch else { return try remove(id) }
    let lines = [Line.opened(version: Self.version, epoch: epoch, all: 0), .past(gone: [gone])]
    try Durable.replace(file(id), with: Self.bytes(lines), flush: flush)
    groups[id] = Group()
    groups[id]!.read(try Self.bytes(lines))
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
      // It was cut off between the question and the end of what had joined it.
      for (id, group) in groups where !group.isUnreadable {
        for old in group.gone where old.group != id && groups[old.group] != nil { try remove(old.group) }
        for (old, other) in groups where other.isAsked && old != id && !other.vanished.isEmpty {
          if group.isAsked, Set(other.ids).isSubset(of: group.ids) { try remove(old) }
        }
      }
      return try body()
    }
  }
}
