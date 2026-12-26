import Foundation

// What the app and the agent hand each other, as files in a folder of this person. The page never talks to the app.
// The words are those of `packages/shared/src/space-folder.ts`, with one more of the agent's own: `signed-in`.

struct FolderAsk: Codable, Equatable {
  enum Action: String, Codable {
    case prepare, connect, show, retry, answer, dismiss, limit, stay
    case showAside = "show-aside"
    /// The word about a folder that has left is read.
    case closeGone = "close-gone"
    case keepWhole = "keep-whole"
    case freeUp = "free-up"
    case turnOff = "turn-off"
    case signOut = "sign-out"
    /// This person has access now. The folders of everybody else are to leave.
    case signedIn = "signed-in"
  }
  /// The agent has told the page long ago that nothing came of an older one, and nobody expects it any more.
  static let patience: TimeInterval = 10

  let id: String
  /// In ms.
  let at: Double
  let action: Action
  let person: String
  var team: String?
  var fresh: Bool?
  /// Of `connect`: the server of the folders and the space in Soty, as the agent knows them, and the name of the space.
  var base: URL?
  var site: URL?
  var space: String?
  var expiresAt: String?
  var file: String?
  var group: String?
  var answer: String?
  var shown: Int?
  var kind: String?
  var number: Int?
  var item: String?
  var limit: String?
  var on: Bool?
  var when: String?
}

struct FolderReply: Codable, Equatable {
  enum Refused: String, Codable, Error {
    case invalid = "SPACE_FOLDER_INVALID"
    case notFound = "SPACE_FOLDER_NOT_FOUND"
    case connected = "SPACE_FOLDER_CONNECTED"
    case failed = "SPACE_FOLDER_FAILED"
  }
  struct Hashes: Codable, Equatable {
    let installation: String
    let hostHash: String
    let tokenHash: String
  }
  var error: Refused?
  var pass: Hashes?
}

/// Written as null and not left out.
@propertyWrapper
struct OrNull<Value: Encodable & Equatable>: Encodable, Equatable {
  var wrappedValue: Value?
  init(wrappedValue: Value?) { self.wrappedValue = wrappedValue }
  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    if let wrappedValue { try container.encode(wrappedValue) } else { try container.encodeNil() }
  }
}

/// `SpaceFolderBoard`.
struct FolderBoard: Encodable, Equatable {
  enum Phase: String, Codable { case connecting, enable, listing, on, waiting, leaving }
  enum Why: String, Codable {
    case system, server, unknown
    case noRoom = "no-room"
  }
  struct File: Encodable, Equatable {
    let id: String
    let name: String
    @OrNull var fraction: Double?
    @OrNull var problem: String?
  }
  struct Refused: Codable, Equatable {
    let need: Int64
    let free: Int64
  }
  struct Storage: Encodable, Equatable {
    var used: Int64 = 0
    var kept: Int64 = 0
    var free: Int64 = 0
    var space: Int64 = 0
    var limit = "auto"
    var whole = false
    @OrNull var refused: Refused? = nil
  }
  struct Question: Encodable, Equatable {
    let group: String
    let files: Int
    @OrNull var until: Int?
    @OrNull var folder: String?
    let catalogs: Int
  }
  struct Entry: Encodable, Equatable {
    let item: String
    let name: String
    let reason: String
    let names: [String]
    @OrNull var newItem: String?
    @OrNull var newName: String?
  }
  struct Notice: Encodable, Equatable {
    let kind: String
    let number: Int
    let entries: [Entry]
  }
  struct Folder: Encodable, Equatable {
    let team: String
    let person: String
    let name: String
    let phase: Phase
    /// Of `leaving`, when it was not this person who wanted it: `other-person`.
    @OrNull var why: String? = nil
    let listed: Int
    @OrNull var total: Int?
    let connection: String
    /// Of `offline`: the server answers, and only with an error.
    let down: Bool
    let since: Int
    let unsent: Int
    /// All of them, and `files` has the first fifty.
    let problems: Int
    let files: [File]
    let storage: Storage
    let power: Bool
    let questions: [Question]
    let notices: [Notice]
  }
  struct Aside: Encodable, Equatable {
    let team: String
    let person: String
    let files: Int
  }
  struct Gone: Encodable, Equatable {
    let team: String
    let person: String
    let why: String
    /// Everything had been sent.
    let safe: Bool
  }
  struct Failed: Codable, Equatable {
    let team: String
    let person: String
    let why: Why
  }
  static let files = 50

  var version = 1
  var folders: [Folder] = []
  var aside: [Aside] = []
  var gone: [Gone] = []
  @OrNull var failed: Failed? = nil
}

struct FolderMailbox {
  private let asks: URL
  private let answers: URL
  private let board: URL

  init(folder: URL) throws {
    (asks, answers) = (folder.appendingPathComponent("asks"), folder.appendingPathComponent("answers"))
    board = folder.appendingPathComponent("board.json")
    for place in [folder, asks, answers] {
      try FileManager.default.createDirectory(
        at: place, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }
  }

  /// Each is given out once, in the order in which they came.
  func take(now: Date) -> [FolderAsk] {
    var taken: [FolderAsk] = []
    for file in files(in: asks) {
      let bytes = try? Data(contentsOf: file)
      // What cannot be taken away would be done again and again.
      guard unlink(file.path) == 0, let bytes, let ask = try? JSONDecoder().decode(FolderAsk.self, from: bytes),
        UUID(uuidString: ask.id) != nil
      else { continue }
      if abs(now.timeIntervalSince1970 - ask.at / 1000) <= FolderAsk.patience { taken.append(ask) }
    }
    // Nobody has fetched these, and there may be hashes in them.
    for file in files(in: answers) {
      let written = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
      if let written, now.timeIntervalSince(written) > 6 * FolderAsk.patience { unlink(file.path) }
    }
    return taken.sorted { ($0.at, $0.id) < ($1.at, $1.id) }
  }
  func answer(_ reply: FolderReply, to ask: FolderAsk) throws {
    try Durable.replace(answers.appendingPathComponent("\(ask.id).json"), with: Self.encoder.encode(reply))
  }

  /// The agent sees that the file is another one; what says the same is not written again.
  func publish(_ news: FolderBoard) throws {
    let bytes = try Self.encoder.encode(news)
    if (try? Data(contentsOf: board)) != bytes { try Durable.replace(board, with: bytes) }
  }

  private func files(in folder: URL) -> [URL] {
    let all = try? FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
    return (all ?? []).filter { $0.pathExtension == "json" }
  }
  private static let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return encoder
  }()
}
