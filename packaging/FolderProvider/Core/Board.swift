import Foundation

/// What the app shows about a folder: it lies in files, for the app may start after everything has happened. The
/// form is described in `../README.md`.
final class Board {
  static let version = 1

  enum Connection: String, Codable {
    case good, offline, signIn, hold, removed, updateSoty, otherHistory
  }
  struct Question: Codable, Equatable {
    let group: String
    let files: Int
    /// So many of them have left before the question. The trash of Soty holds them until this day, in seconds since
    /// 1970; nil when there are none.
    let gone: Int
    let until: Double?
    /// nil: the files lay in several folders, or in the space itself.
    let folder: String?
    let catalogs: Int
  }
  /// An error at a file.
  struct Problem: Codable, Equatable {
    let item: String
    let name: String
    let code: String
    /// In seconds since 1970, when it was said last.
    let at: Double
    /// The folder of a file that has no id yet. Absent for any other, and in what an older Soty has written.
    var parent: String?
    /// When it was said first; absent when that is `at`.
    var since: Double?

    /// The system may offer a file again under another number, and then its place says that it is the same.
    func isOf(_ item: String, in parent: String?, named name: String) -> Bool {
      self.item == item
        || parent != nil && self.parent == parent && ItemName.forServer(self.name) == ItemName.forServer(name)
    }
  }
  /// «Повернути» could not bring these back: they lie in the trash of Soty until this day.
  struct Left: Codable, Equatable {
    let group: String
    let files: Int
    let until: Double
  }
  struct State: Codable, Equatable {
    var version = Board.version
    var connection = Connection.good
    /// Of `offline`: the server has answered, and only with an error. Absent when nothing answers.
    var isDown: Bool?
    /// Since when the system has to hear that it may ask again, in seconds since 1970, until it has heard it: when the
    /// connection broke last, or when a file that waits for its time may leave. The app looks every few seconds, and a
    /// short break would be over before that.
    var easeAt: Double?
    /// Of `removed`: the reason the server gave.
    var why: String?
    /// With its refusal the server has named another history of the space than that of the list here. Once said, it
    /// stays so. Absent in what was written before there was such a field.
    var hasOtherHistory: Bool?
    var waiting = 0
    var questions: [Question] = []
    var problems: [Problem] = []
    /// Until the app has shown it.
    var left: [Left] = []
    /// The extension has something to do then, in seconds since 1970. The system may have ended it meanwhile, and the
    /// app has it started again.
    var wake: Double?

    /// The space was brought back from a copy: what the list and the queue here call sent it may no longer have.
    var isOfOtherHistory: Bool { connection == .otherHistory || hasOtherHistory == true }
  }

  enum Kind: String, Codable, CaseIterable {
    /// A catalogue stays on the old video, and the new one lies beside it.
    case replaced
    /// The server did not let a file go.
    case returned
    /// The deleted files were in launches or in tasks.
    case launched
  }
  struct Entry: Codable, Equatable {
    let item: String
    let name: String
    let reason: Reason
    var newItem: String?
    var newName: String?
    /// The person did it without a connection.
    var offline = false
    /// Of `launched`: all that was deleted together with it. «Повернути» is about the whole of it.
    var group: String?
    /// Of `launched`: the tasks the file was in, by name; `reason` has the launches. One without a name is "".
    var tasks: [String]?
    /// That of the notice when this entry came.
    var number: Int?
  }
  /// One for each kind, however much has happened: ten notices about ten files are nine too many.
  struct Event: Codable, Equatable {
    var version = Board.version
    let kind: Kind
    /// Grows with every entry and never goes back: the app shows its notice anew when it knows a smaller one.
    var number = 0
    var entries: [Entry] = []
  }

  private let folder: URL
  init(folder: URL) throws {
    self.folder = folder
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  }

  func state() throws -> State { try read("state") ?? State() }
  func change(_ edit: (inout State) -> Void) throws {
    try locked {
      let old: State? = try read("state")
      var new = old ?? State()
      edit(&new)
      if new != old { try write(new, "state") }
    }
  }

  func event(_ kind: Kind) throws -> Event? {
    let event: Event? = try read(kind.rawValue)
    return event?.entries.isEmpty == false ? event : nil
  }
  func add(_ kind: Kind, _ entry: Entry) throws {
    try locked {
      var event: Event = try read(kind.rawValue) ?? Event(kind: kind)
      var entry = entry
      entry.number = event.entries.first { $0.item == entry.item }?.number
      if event.entries.contains(entry) { return }
      event.entries.removeAll { $0.item == entry.item }
      event.number += 1
      entry.number = event.number
      event.entries.append(entry)
      try write(event, kind.rawValue)
    }
  }
  /// The person has answered or closed it. `item`: only this entry. `number` is that of the notice they saw: what
  /// has come after it they do not know yet.
  func dismiss(_ kind: Kind, item: String? = nil, upTo number: Int = .max) throws {
    try forget(kind) { (item == nil || $0.item == item) && ($0.number ?? 0) <= number }
  }
  /// All that was deleted together has been asked back.
  func dismiss(party group: String) throws { try forget(.launched) { $0.group == group } }
  private func forget(_ kind: Kind, _ isOver: (Entry) -> Bool) throws {
    try locked {
      guard var event: Event = try read(kind.rawValue) else { return }
      event.entries.removeAll(where: isOver)
      try write(event, kind.rawValue)
    }
  }

  private struct Wish: Codable {
    let address: URL
    let at: Double
  }
  /// The extension can open nothing itself, and the app does it at once or not at all.
  static let wish: TimeInterval = 10
  func open(_ address: URL, now: Date) throws {
    try locked { try write(Wish(address: address, at: now.timeIntervalSince1970), "open") }
  }
  /// What the app is to open. Every wish is given out once.
  func toOpen(now: Date) throws -> URL? {
    try locked {
      guard let wish: Wish = try read("open") else { return nil }
      try erase("open")
      return (0...Self.wish).contains(now.timeIntervalSince1970 - wish.at) ? wish.address : nil
    }
  }

  private func file(_ name: String) -> URL { folder.appendingPathComponent("\(name).json") }
  /// What cannot be read was written by another version, and nothing here is needed for the files of the person.
  private func read<T: Decodable>(_ name: String) throws -> T? {
    guard let bytes = try? Data(contentsOf: file(name)) else { return nil }
    return try? JSONDecoder().decode(T.self, from: bytes)
  }
  private func write(_ value: some Encodable, _ name: String) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    try Durable.replace(file(name), with: encoder.encode(value))
  }
  private func erase(_ name: String) throws {
    guard unlink(file(name).path) == 0 || errno == ENOENT else { throw Durable.Failure(step: "erase", code: errno) }
  }
  private func locked<T>(_ body: () throws -> T) throws -> T {
    try Durable.locked(folder.appendingPathComponent("lock"), body)
  }
}
