import CryptoKit
import Foundation

// What the edge function `space-folder` says. Field names are those of the server. An answer that cannot be
// read as one of these is treated as a broken connection, never as a fact about the space.

/// Opens a space to whoever holds it: the token of a computer, the name of a channel. It never prints itself,
/// so it cannot reach a log through an error or a description.
struct Secret: Codable, Hashable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  let value: String
  init(_ value: String) { self.value = value }
  init(from decoder: Decoder) throws { value = try decoder.singleValueContainer().decode(String.self) }
  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(value)
  }
  /// What the server and a log may see.
  var hash: String { Hex.text(SHA256.hash(data: Data(value.utf8))) }
  var description: String { "secret \(hash.prefix(8))" }
  var debugDescription: String { description }
  var customMirror: Swift.Mirror { Swift.Mirror(self, children: []) }

  static func random() -> Secret {
    let bytes = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    return Secret(
      bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: ""))
  }
}

enum Hex {
  static func text<Bytes: Sequence>(_ bytes: Bytes) -> String where Bytes.Element == UInt8 {
    bytes.map { String(format: "%02x", $0) }.joined()
  }
  /// nil unless `text` is exactly `count` bytes in lowercase hex.
  static func bytes(_ text: String, count: Int) -> Data? {
    let digits = Array(text.utf8)
    guard digits.count == count * 2 else { return nil }
    let values = digits.compactMap { digit -> UInt8? in
      switch digit {
      case 0x30...0x39: return digit - 0x30
      case 0x61...0x66: return digit - 0x61 + 10
      default: return nil
      }
    }
    guard values.count == digits.count else { return nil }
    return Data(stride(from: 0, to: values.count, by: 2).map { values[$0] << 4 | values[$0 + 1] })
  }
}

struct SpaceItem: Codable, Equatable {
  enum Kind: String, Codable { case file, folder, catalog }
  /// `active` under a folder that is in the trash is hidden by that folder, not by itself.
  enum State: String, Codable { case active, trashed }

  var id: String
  var parentId: String?
  var kind: Kind
  /// As it lies on the disk: the server has already made it unique in its folder and replaced `/`.
  var name: String
  /// As it is called in Soty.
  var title: String
  var state: State
  /// The `content_id` of a file. It is a hash and not a counter: versions can be equal, never newer.
  var contentV: String?
  var metaV: Int
  var seq: Int
  var size: Int64?
  var modifiedAt: String?
  /// Of a catalogue: the videos it stands on.
  var uses: [String]?
  /// Until then a person without the right to delete may take this away again, for they have just brought it: a
  /// moment of the server in milliseconds. It is only a hint for the window before the deletion; the server decides.
  var mayTrashUntil: Int64?
}

extension SpaceItem {
  /// The last two only help to say something in time. In a form this program does not know they are not there, and
  /// the list is read all the same.
  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: CodingKeys.self)
    self.init(
      id: try row.decode(String.self, forKey: .id),
      parentId: try row.decodeIfPresent(String.self, forKey: .parentId),
      kind: try row.decode(Kind.self, forKey: .kind),
      name: try row.decode(String.self, forKey: .name),
      title: try row.decode(String.self, forKey: .title),
      state: try row.decode(State.self, forKey: .state),
      contentV: try row.decodeIfPresent(String.self, forKey: .contentV),
      metaV: try row.decode(Int.self, forKey: .metaV),
      seq: try row.decode(Int.self, forKey: .seq),
      size: try row.decodeIfPresent(Int64.self, forKey: .size),
      modifiedAt: try row.decodeIfPresent(String.self, forKey: .modifiedAt),
      uses: try? row.decode([String].self, forKey: .uses),
      mayTrashUntil: try? row.decode(Int64.self, forKey: .mayTrashUntil))
  }
}

/// One line of the journal: a row of the space, or the mark that it was erased for good.
enum SpaceRow: Equatable, Decodable {
  case item(SpaceItem)
  case gone(id: String, seq: Int)

  var id: String {
    switch self {
    case .item(let item): return item.id
    case .gone(let id, _): return id
    }
  }
  var seq: Int {
    switch self {
    case .item(let item): return item.seq
    case .gone(_, let seq): return seq
    }
  }

  private enum Key: CodingKey { case id, seq, state }
  init(from decoder: Decoder) throws {
    let row = try decoder.container(keyedBy: Key.self)
    if try row.decode(String.self, forKey: .state) == "gone" {
      self = .gone(id: try row.decode(String.self, forKey: .id), seq: try row.decode(Int.self, forKey: .seq))
    } else {
      self = .item(try SpaceItem(from: decoder))
    }
  }
}

/// The answer to every request that changes something. `complete`: `items` has every row of `prev + 1 … seq`.
struct SpaceChange: Decodable {
  let epoch: String
  let prev: Int
  let seq: Int
  let complete: Bool
  let items: [SpaceRow]
  /// The row that was asked about.
  let item: SpaceRow?
  /// The copy that was laid beside it, because the file had changed meanwhile.
  let conflict: SpaceRow?
  /// This `op` was done before.
  let `repeat`: Bool?
  /// Nothing was created: the same thing was already there.
  let existing: Bool?
  /// Of a deletion or a return: what the server has not done, while it has done the rest.
  let refused: [RefusedRow]?
  /// Of a deletion: where what has gone is used.
  let usedIn: [Use]?
}

/// One row of a request about many, with a reason of its own. The other rows went.
struct RefusedRow: Decodable, Equatable {
  struct Catalog: Decodable, Equatable { let name: String }
  let id: String
  let error: String
  /// In IN_USE. Empty: a catalogue is being made of it right now.
  let catalogs: [Catalog]?
}

struct Use: Decodable, Equatable {
  /// `launch` or `task`.
  let kind: String
  let id: String
  /// A launch without an offer has none.
  let name: String?
  /// Of those that were named in the request.
  let items: [String]
}

/// What is awaited of an upload.
struct UploadPlan: Decodable, Equatable {
  let id: String
  let partSize: Int
  let partCount: Int
  let have: [Int]
}

enum UploadAnswer: Decodable {
  case done(SpaceChange)
  case plan(UploadPlan)
  private enum Key: CodingKey { case done }
  init(from decoder: Decoder) throws {
    let done = try decoder.container(keyedBy: Key.self).decodeIfPresent(Bool.self, forKey: .done)
    self = done == true ? .done(try SpaceChange(from: decoder)) : .plan(try UploadPlan(from: decoder))
  }
}

struct SignedParts: Decodable {
  struct Part: Decodable {
    let n: Int
    let url: URL
  }
  let parts: [Part]
  let have: [Int]
}

struct ListPage: Decodable {
  let epoch: String
  /// Of the first page; the others repeat it. The changes are read from here once the list is whole.
  let cursor: Int
  /// Where the next page begins; nil on the last one.
  let after: String?
  let items: [SpaceRow]
  let rootId: String
  let role: String
  let mayDelete: Bool
  let mountId: String
  let device: String
  let person: String
}

struct ChangesPage: Decodable {
  let epoch: String
  let prev: Int
  let seq: Int
  let more: Bool
  let complete: Bool
  let items: [SpaceRow]
  let role: String
  let mayDelete: Bool
  /// The only answer that names the channel.
  let channel: Secret
  let channelHash: String
}

/// The event `change` of the channel. `items` is nil when there are too many of them to send.
struct SpaceSignal: Decodable {
  let epoch: String
  let prev: Int
  let seq: Int
  let items: [SpaceRow]?
}

/// The event `rights`, the last one of a channel.
struct RightsSignal: Decodable {
  let lost: [String]
}

struct DownloadAnswer: Decodable {
  let item: SpaceItem
  let url: URL
  let expiresAt: ServerTime
}

struct RenewedPass: Decodable {
  let expiresAt: ServerTime
}

struct CheckedSpace: Encodable {
  let token: Secret
  let epoch: String
  let seq: Int
  let channelHash: String
}

struct CheckAnswer: Decodable {
  /// A space that is behind (`error` is nil), or one that this computer no longer has.
  struct Space: Decodable, Equatable {
    let place: Int
    let error: String?
  }
  let spaces: [Space]
}

// What is asked. `op` is not here: the outbox adds it, once for an intent.

struct NewFolder: Encodable {
  let parent: String
  let name: String
}

struct ItemUpdate: Encodable {
  let id: String
  var name: String?
  var parent: String?
  var baseMetaV: Int?
}

struct NewUpload: Encodable {
  let parent: String
  let name: String
  let size: Int64
  let contentId: String
  let savedAt: String
  var contentType: String?
  var itemId: String?
  /// The version that lay on this disk when the person began to change it.
  var baseContentV: String?
  /// The system offers a file again after it has lost its state.
  var mayAlreadyExist: Bool?
}

/// A deletion, from one file to a whole folder.
struct TrashRequest: Encodable, Equatable {
  /// The server takes no more at once. A larger action comes in several requests with one `group`.
  static let most = 500

  struct Item: Encodable, Equatable {
    let id: String
    /// The greatest number the person can have seen: a newer change of somebody else saves the file.
    let seen: Int
    let baseContentV: String?
  }
  let epoch: String
  let group: String
  /// How many files the person saw in the question and agreed to; nil when nobody was asked.
  let confirmed: Int?
  let items: [Item]

  var parts: [TrashRequest] {
    stride(from: 0, to: items.count, by: Self.most).map {
      TrashRequest(
        epoch: epoch, group: group, confirmed: confirmed, items: Array(items[$0..<min($0 + Self.most, items.count)]))
    }
  }
  func only(_ ids: Set<String>) -> TrashRequest {
    TrashRequest(epoch: epoch, group: group, confirmed: confirmed, items: items.filter { ids.contains($0.id) })
  }
}

/// A moment as Postgres writes it, with any number of digits after the second.
struct ServerTime: Decodable, Equatable {
  let date: Date
  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    guard let date = Self.read(try container.decode(String.self)) else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not a moment")
    }
    self.date = date
  }
  static func read(_ text: String) -> Date? {
    let whole = text.replacingOccurrences(of: "\\.\\d+", with: "", options: .regularExpression)
    return ISO8601DateFormatter().date(from: whole)
  }
}

/// The clock on the wall of the person, which has no zone: it goes into the name of a copy beside a file.
enum WallClock {
  static func text(_ date: Date, zone: TimeZone = .current) -> String {
    let format = DateFormatter()
    // Without it a Mac set to the Buddhist calendar would write the year 2569.
    format.locale = Locale(identifier: "en_US_POSIX")
    format.calendar = Calendar(identifier: .gregorian)
    format.timeZone = zone
    format.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    return format.string(from: date)
  }
}
