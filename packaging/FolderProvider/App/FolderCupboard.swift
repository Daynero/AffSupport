import Foundation

/// One folder as the app wants it. It is on the disk before anything is done about it, and the app goes on from here
/// after it was ended in the middle.
struct FolderRecord: Codable, Equatable {
  /// Why the folder goes away. It stands in the note beside the files that were not sent.
  enum Farewell: String, Codable { case turnedOff, signedOut, otherPerson, rightLost, otherHistory }
  struct Leaving: Codable, Equatable {
    let why: Farewell
    /// Where the files go that were not sent. Decided once: a second attempt fills the same folder.
    let aside: URL
    /// The person is to see them.
    var isToShow = false
    /// The space was brought back from a copy, and so all that is on the disk is put aside. It stands here because the
    /// board of the folder may be gone before the folder is. Absent in what an older Soty has written.
    var hasOtherHistory: Bool?
  }

  static let version = 1
  var version = FolderRecord.version
  let domain: String
  let team: String
  let person: String
  var name: String
  /// Since when the connection is what it is, and what it is.
  var since: Double
  var connection = Board.Connection.good
  /// The system knows the folder.
  var isAdded = false
  /// The person has let it in, in the Finder.
  var isEnabled = false
  var isListed = false
  /// The Finder has shown it once.
  var isShown = false
  /// It goes as soon as everything is sent.
  var isWaiting = false
  var leaving: Leaving?
  /// `Face.form` as the system has the files.
  var form: Int?
  /// Gigabytes; nil leaves it to the system.
  var limit: Int?
  var refused: FolderBoard.Refused?
  /// The number of the last notice of each kind that the person was told about.
  var told: [String: Int] = [:]
  /// The questions they were told about.
  var asked: [String] = []
  /// The files that were not sent and that they were told about, until all of these are sent.
  var unsent: FolderUnsent?

  init(team: String, person: String, name: String, now: Date) {
    domain = FolderRecord.domain(team: team, person: person)
    (self.team, self.person, self.name, since) = (team, person, name, now.timeIntervalSince1970)
  }

  /// The id of the folder for the system. It never changes: the system would take another one for another folder.
  static func domain(team: String, person: String) -> String { "\(team)-\(person)" }

  var phase: FolderBoard.Phase {
    // A folder that is built anew does not go for the person.
    if let leaving { return leaving.why == .otherHistory ? .listing : .leaving }
    if !isAdded { return .connecting }
    if !isEnabled { return .enable }
    if !isListed || connection == .otherHistory { return .listing }
    return isWaiting ? .waiting : .on
  }
}

/// Files that were not sent, in the home folder. Soty never takes them away.
struct FolderLeft: Codable, Equatable {
  let team: String
  let person: String
  let folder: URL
}

/// A folder that has left because another person signed in to Soty. Its own person did nothing for that, and finds the
/// word about it in the space until they turn the folder on again or put the word away.
struct FolderGone: Codable, Equatable {
  let team: String
  let person: String
  let why: FolderRecord.Farewell
  /// Everything had been sent: nothing of it lies anywhere on this computer.
  let isSafe: Bool

  func isOf(_ team: String, _ person: String) -> Bool { self.team == team && self.person == person }
}

/// What the app keeps in the group beside `Folders/<domain>`: a secret that is not in use yet, and what stays when a
/// folder is gone.
final class FolderCupboard {
  /// The page comes back with the yes of the server within minutes.
  static let patience: TimeInterval = 3600

  let group: URL
  private let hostHash: String
  init(group: URL, hostHash: String = HostHash.current) {
    (self.group, self.hostHash) = (group, hostHash)
  }

  // Folders --------------------------------------------------------------------------------------

  func shelf(_ domain: String) -> Shelf? { Shelf(group: group, domain: domain) }
  func passes(_ domain: String) -> PassStore? {
    shelf(domain).map { PassStore(file: $0.folder.appendingPathComponent("pass.json"), hostHash: hostHash) }
  }
  var domains: [String] {
    let all = group.appendingPathComponent("Folders")
    return ((try? FileManager.default.contentsOfDirectory(atPath: all.path)) ?? []).sorted()
  }

  /// `unread`: something is written down about the folder, and this Soty cannot tell what. That is no word about the
  /// folder itself, and nothing is taken away for it.
  enum Written { case record(FolderRecord), unread, nothing }
  func written(_ domain: String) -> Written {
    guard let file = shelf(domain)?.folder.appendingPathComponent("app.json") else { return .nothing }
    do {
      let record = try JSONDecoder().decode(FolderRecord.self, from: Data(contentsOf: file))
      return record.domain == domain ? .record(record) : .unread
    } catch CocoaError.fileReadNoSuchFile {
      return .nothing
    } catch {
      return .unread
    }
  }
  func save(_ record: FolderRecord) throws {
    guard let folder = shelf(record.domain)?.folder else { throw FolderReply.Refused.invalid }
    try Self.make(folder)
    try Durable.replace(folder.appendingPathComponent("app.json"), with: JSONEncoder().encode(record))
  }
  /// The secret goes first, and the record last: until then the app knows that there is something to take away.
  func erase(_ domain: String, but kept: Set<String> = []) throws {
    guard let folder = shelf(domain)?.folder else { return }
    if !kept.contains("pass.json") { try passes(domain)?.erase() }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    for name in names.sorted(by: { ($0 == "app.json" ? 1 : 0, $0) < ($1 == "app.json" ? 1 : 0, $1) })
    where !kept.contains(name) {
      try FileManager.default.removeItem(at: folder.appendingPathComponent(name))
    }
    if kept.isEmpty { try FileManager.default.removeItem(at: folder) }
  }

  // A secret before its time ---------------------------------------------------------------------

  private func prepared(_ domain: String) -> URL {
    group.appendingPathComponent("Prepared").appendingPathComponent(domain)
  }
  /// The same hash until it is used or too old: the page may ask again when it has not heard the answer.
  func prepare(_ domain: String, isFresh: Bool, now: Date) throws -> String {
    let folder = prepared(domain)
    try Self.make(folder)
    let passes = PassStore(file: folder.appendingPathComponent("pass.json"), hostHash: hostHash)
    if !isFresh, isYoung(folder, now), let token = try passes.token() { return token.hash }
    let hash = try passes.create()
    try Durable.replace(folder.appendingPathComponent("made"), with: Data("\(now.timeIntervalSince1970)".utf8))
    return hash
  }
  /// The server has said yes. The secret takes the place of the one that has worked until now, in one step.
  func use(_ domain: String, until date: Date, now: Date) throws {
    let folder = prepared(domain)
    guard isYoung(folder, now), let place = shelf(domain)?.folder else { throw FolderReply.Refused.notFound }
    let file = folder.appendingPathComponent("pass.json")
    let passes = PassStore(file: file, hostHash: hostHash)
    guard try passes.token() != nil else { throw FolderReply.Refused.notFound }
    try passes.granted(until: date)
    try Self.make(place)
    let live = place.appendingPathComponent("pass.json")
    // The extension may be writing a renewed one just now.
    try Durable.locked(live.appendingPathExtension("lock")) { try Durable.replace(live, with: Data(contentsOf: file)) }
    try FileManager.default.removeItem(at: folder)
  }
  func sweep(now: Date) {
    let all = group.appendingPathComponent("Prepared")
    for name in (try? FileManager.default.contentsOfDirectory(atPath: all.path)) ?? [] {
      let folder = all.appendingPathComponent(name)
      if !isYoung(folder, now) { try? FileManager.default.removeItem(at: folder) }
    }
  }
  private func isYoung(_ folder: URL, _ now: Date) -> Bool {
    let made = try? String(contentsOf: folder.appendingPathComponent("made"), encoding: .utf8)
    guard let made = made.flatMap(TimeInterval.init) else { return false }
    return (0..<Self.patience).contains(now.timeIntervalSince1970 - made)
  }

  /// The person goes, and what was prepared for them goes too.
  func drop(person: String) {
    let all = group.appendingPathComponent("Prepared")
    for name in (try? FileManager.default.contentsOfDirectory(atPath: all.path)) ?? [] where name.hasSuffix(person) {
      try? FileManager.default.removeItem(at: all.appendingPathComponent(name))
    }
  }

  // This computer --------------------------------------------------------------------------------

  /// By this name the server knows the copy of Soty on this computer.
  func installation() throws -> String {
    try Self.make(group)
    let file = group.appendingPathComponent("installation")
    if let known = try? String(contentsOf: file, encoding: .utf8), UUID(uuidString: known) != nil { return known }
    let new = UUID().uuidString.lowercased()
    try Durable.replace(file, with: Data(new.utf8))
    return new
  }
  var hash: String { hostHash }
  /// Nobody has asked for a folder on this computer yet, and Soty does nothing about folders.
  var isUsed: Bool { FileManager.default.fileExists(atPath: group.appendingPathComponent("installation").path) }

  func speak(_ language: InterfaceLanguage, system: InterfaceLanguage) throws {
    try Speech.save(language, system: system, group: group)
  }

  private var leftFile: URL { group.appendingPathComponent("aside.json") }
  func left() -> [FolderLeft] {
    (try? Data(contentsOf: leftFile)).flatMap { try? JSONDecoder().decode([FolderLeft].self, from: $0) } ?? []
  }
  func remember(_ new: FolderLeft) throws {
    let known = left()
    if !known.contains(new) { try Durable.replace(leftFile, with: JSONEncoder().encode(known + [new])) }
  }

  private var goneFile: URL { group.appendingPathComponent("gone.json") }
  func gone() -> [FolderGone] {
    (try? Data(contentsOf: goneFile)).flatMap { try? JSONDecoder().decode([FolderGone].self, from: $0) } ?? []
  }
  func save(_ gone: [FolderGone]) throws { try Durable.replace(goneFile, with: JSONEncoder().encode(gone)) }

  private static func make(_ folder: URL) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  }
}
