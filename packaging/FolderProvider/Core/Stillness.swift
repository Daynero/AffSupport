import Foundation

/// Is a file finished? A program that renders for an hour writes into the folder all that time, and without a rule
/// 1 MB of 96 was in the space after half a second (measured).
///
/// Who has the file open cannot be seen from the sandbox of the extension. But as long as somebody writes into it,
/// the system hands over the same old copy of it again and again, 1 MB when 16 are on the disk. So a file goes when
/// the copy is the file, and when it has not changed for `still`. The second alone is not enough: a program can keep
/// a file open and be silent for longer.
///
/// What this does not see: a program that closes its file, is silent for longer and then writes on. The half goes
/// then, and after it the whole as its next version.
enum Stillness {
  static let still: TimeInterval = 10
  /// A system that does not keep the time of a file in its copy would hold every file back for ever. So a copy of the
  /// same size goes after a longer silence. Should it be an old one after all, the system brings the new one as soon
  /// as the file is closed.
  static let enough: TimeInterval = 60

  struct Look: Equatable {
    var size: Int64
    var changed: Date

    init(size: Int64, changed: Date) { (self.size, self.changed) = (size, changed) }
    init?(_ url: URL) {
      // The extension lives in a sandbox, and the folder of its own space is outside of it.
      let isOpened = url.startAccessingSecurityScopedResource()
      defer { if isOpened { url.stopAccessingSecurityScopedResource() } }
      var state = stat()
      guard lstat(url.path, &state) == 0 else { return nil }
      let changed = Double(state.st_mtimespec.tv_sec) + Double(state.st_mtimespec.tv_nsec) / 1e9
      self.init(size: Int64(state.st_size), changed: Date(timeIntervalSince1970: changed))
    }
    /// A time that went through a database or another disk may have lost its last digits.
    func isSame(as other: Look) -> Bool {
      size == other.size && abs(changed.timeIntervalSince(other.changed)) < 0.001
    }
  }

  /// Its content is on this disk. The system would ask us for any other, and what was erased nobody can bring.
  static func isHere(_ url: URL) -> Bool {
    let isOpened = url.startAccessingSecurityScopedResource()
    defer { if isOpened { url.stopAccessingSecurityScopedResource() } }
    var state = stat()
    return lstat(url.path, &state) == 0 && state.st_mode & S_IFMT == S_IFREG
      && state.st_flags & UInt32(SF_DATALESS) == 0
  }

  /// The folder can be seen, and nothing of this name lies in it. Whatever else goes wrong says nothing.
  static func isGone(_ name: String, from folder: URL) -> Bool {
    let isOpened = folder.startAccessingSecurityScopedResource()
    defer { if isOpened { folder.stopAccessingSecurityScopedResource() } }
    var state = stat()
    guard lstat(folder.path, &state) == 0 else { return false }
    return lstat(folder.appendingPathComponent(name).path, &state) != 0 && errno == ENOENT
  }

  /// `since` is when it was first seen like this. A time from the future, from a camera with a wrong clock, says
  /// nothing, and then only `since` counts.
  static func isStill(_ look: Look, since: Date, now: Date, for time: TimeInterval = still) -> Bool {
    now >= quietAt(look, since: since, for: time)
  }
  static func quietAt(_ look: Look, since: Date, for time: TimeInterval = still) -> Date {
    (look.changed <= since ? look.changed : since).addingTimeInterval(time)
  }

  /// `given` is the copy the system has handed over, `live` the file in the folder; nil when it cannot be seen.
  static func isFinished(given: Look, live: Look?, since: Date, now: Date) -> Bool {
    if let live, !live.isSame(as: given) {
      return live.size == given.size && isStill(live, since: since, now: now, for: enough)
    }
    return isStill(live ?? given, since: since, now: now)
  }
}

/// A file the system was told to wait with. It does not come back by itself: it has to be told that it may.
struct Unfinished: Equatable {
  let item: String
  /// Of a new file, which has no id to be found by.
  let parent: String?
  let name: String
  var look: Stillness.Look
  /// When it was first seen like this, and so the last time that it was seen to change.
  var since: Date
  /// How often the system was told that it may ask again, while the file looked like this, and when it was last.
  var rings = 0
  var rung = Date.distantPast

  /// It may bring an old copy even then, for the program still has the file open. So it is told again, less and
  /// less often.
  static let longestPause: TimeInterval = 60
  /// The window of the folder says why the file does not leave when it has not changed for so long: its program has
  /// forgotten to close it. A film that is rendered for an hour grows all that time, and that is no trouble.
  static let silence: TimeInterval = 600
  func isForgotten(at time: Date) -> Bool { time.timeIntervalSince(since) >= Self.silence }
  var next: Date {
    let quiet = Stillness.quietAt(look, since: since)
    if rings == 0 { return quiet }
    let pause = min(Self.longestPause, Stillness.still * pow(2, Double(min(rings, 10) - 1)))
    return max(quiet, rung.addingTimeInterval(pause))
  }
  /// It looks like this now.
  mutating func see(_ now: Stillness.Look, at time: Date) {
    // A clock that was set back must not keep it waiting until it has gone round again.
    if look.isSame(as: now), since <= time, rung <= time { return }
    (look, since, rings, rung) = (now, time, 0, .distantPast)
  }
}

extension Outbox {
  static let unfinishedTable = """
    create table if not exists unfinished(
      item text primary key, parent text, name text not null, size integer not null, changed real not null,
      since real not null, rings integer not null, rung real not null
    ) without rowid
    """

  func unfinished() throws -> [Unfinished] {
    try database.rows(
      "select item, parent, name, size, changed, since, rings, rung from unfinished order by since, item"
    ) { row -> Unfinished in
      func date(_ column: Int32) -> Date { Date(timeIntervalSince1970: row.double(column)) }
      return Unfinished(
        item: row.text(0) ?? "", parent: row.text(1), name: row.text(2) ?? "",
        look: .init(size: Int64(row.int(3)), changed: date(4)), since: date(5),
        rings: row.int(6), rung: date(7))
    }
  }
  func watch(_ file: Unfinished) throws {
    try database.run(
      "insert or replace into unfinished values(?, ?, ?, ?, ?, ?, ?, ?)", file.item, file.parent, file.name,
      Int(file.look.size), file.look.changed.timeIntervalSince1970, file.since.timeIntervalSince1970,
      file.rings, file.rung.timeIntervalSince1970)
  }
  func unwatch(_ item: String) throws { try database.run("delete from unfinished where item = ?", item) }
}
