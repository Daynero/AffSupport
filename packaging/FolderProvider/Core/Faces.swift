import Foundation

/// A row as the Finder shows it.
struct Face: Equatable {
  let item: SpaceItem
  /// The version of all that is here beside the content.
  let version: String
  /// It cannot be deleted from the folder: a catalogue, or a video one stands on.
  let isHeld: Bool
  /// Of a folder: the catalogues in it.
  let catalogs: Int
  /// What the window before the deletion says; nil when there is none.
  let warning: String?
  /// Its name in the trash of this Mac; nil when it is not there.
  let nameInBin: String?
  /// Whether its content is to stay on this computer; nil: as that of its folder.
  let keep: Bool?

  /// Of the content. A folder has none, and the address of a catalogue never changes.
  var contentVersion: String { item.contentV ?? item.kind.rawValue }
  /// The end of `version` says that it lay in the trash when the system saw it last.
  static func isFromTrash(_ version: String) -> Bool { version.hasSuffix("t") }
}

/// From where the system asks for changes: a number of one history of the space, and one of this computer.
struct Anchor: Equatable {
  let epoch: String
  let seq: Int
  let pins: Int
  var text: String { "\(epoch):\(seq):\(pins)" }
  init(epoch: String, seq: Int, pins: Int) { (self.epoch, self.seq, self.pins) = (epoch, seq, pins) }
  init?(_ text: String) {
    let parts = text.split(separator: ":")
    guard parts.count == 3, let seq = Int(parts[1]), let pins = Int(parts[2]) else { return nil }
    self.init(epoch: String(parts[0]), seq: seq, pins: pins)
  }
}

struct News: Equatable {
  var changed: [Face] = []
  var gone: [String] = []
  let next: Anchor
  let isMore: Bool
}

extension SpaceFolder {
  static let page = 1000

  func face(_ row: SpaceItem, _ phrases: Phrases) throws -> Face {
    let bin = try row.state == .trashed ? outbox.nameInBin(row.id) ?? row.name : nil
    let pin = try outbox.pin(of: row.id)
    let version = "\(try mirror.mark(of: row.id)).\(pin?.at ?? 0)\(bin == nil ? "" : "t")"
    func made(isHeld: Bool, catalogs: Int, warning: String?) -> Face {
      Face(
        item: row, version: version, isHeld: isHeld, catalogs: catalogs, warning: warning, nameInBin: bin,
        keep: pin?.keep)
    }
    switch row.kind {
    case .catalog: return made(isHeld: true, catalogs: 0, warning: phrases.catalog)
    case .file:
      let holders = try mirror.holders(of: row.id).map(\.title)
      return made(isHeld: !holders.isEmpty, catalogs: 0, warning: holders.isEmpty ? nil : phrases.held(by: holders))
    case .folder:
      let (count, first) = try mirror.catalogs(in: row.id)
      let names = first.map(\.title)
      return made(isHeld: false, catalogs: count, warning: count == 0 ? nil : phrases.folder(count, first: names))
    }
  }

  /// nil: the space has no such file. Asked from the journal when the mirror does not know it.
  func face(of id: String, _ phrases: Phrases) async throws -> Face? {
    if try mirror.cursor == nil || mirror.item(id) == nil { _ = try await refresh() }
    guard let row = try mirror.item(id), try isShown(row) else { return nil }
    return try face(row, phrases)
  }

  /// In its folder, or in the trash of this Mac. What somebody else has thrown away is not here at all.
  private func isShown(_ row: SpaceItem) throws -> Bool {
    try row.id == mirror.root || (row.state == .trashed ? outbox.nameInBin(row.id) != nil : mirror.isLive(row.id))
  }

  /// One page of a folder; the last id leads to the next one.
  func children(of folder: String, after id: String, _ phrases: Phrases) throws -> (faces: [Face], next: String?) {
    let rows = try mirror.children(of: folder, after: id, limit: Self.page)
    return (try rows.map { try face($0, phrases) }, rows.count == Self.page ? rows.last?.id : nil)
  }
  func trash(_ phrases: Phrases) throws -> [Face] {
    try outbox.binned().compactMap { try mirror.item($0) }.filter { $0.state == .trashed }
      .map { try face($0, phrases) }
  }
  /// What lies on this disk: the system keeps it up to date without a window that shows it.
  func workingSet(after id: String, _ phrases: Phrases) throws -> (faces: [Face], next: String?) {
    let ids = try outbox.downloaded(after: id, limit: Self.page)
    let rows = try ids.compactMap { try mirror.item($0) }.filter { try mirror.isLive($0.id) }
    return (try rows.map { try face($0, phrases) }, ids.count == Self.page ? ids.last : nil)
  }

  /// nil: there is no list yet.
  func anchor() throws -> Anchor? {
    guard let epoch = try mirror.epoch, let seq = try mirror.cursor else { return nil }
    return Anchor(epoch: epoch, seq: seq, pins: try outbox.pins())
  }

  /// nil: the anchor is of another history, or older than the list, and the system must read everything anew.
  func news(since text: String, _ phrases: Phrases, limit: Int = SpaceFolder.page) throws -> News? {
    guard let now = try anchor(), let since = Anchor(text), since.epoch == now.epoch, since.seq <= now.seq,
      since.seq >= (try mirror.floor)
    else { return nil }
    var rows = try mirror.news(after: since.seq, limit: limit)
    var isMore = rows.count == limit
    if isMore, let last = rows.last?.mark {
      // One change of a catalogue is news of many files under one number, and the anchor cannot stand between them.
      let whole = rows.filter { $0.mark < last }
      if whole.isEmpty {
        rows = try mirror.news(after: since.seq, limit: Int(Int32.max))
        isMore = false
      } else {
        rows = whole
      }
    }
    let next = isMore ? Anchor(epoch: now.epoch, seq: rows.last?.mark ?? now.seq, pins: since.pins) : now
    var news = News(next: next, isMore: isMore)
    for (row, _) in rows {
      if case .item(let item) = row, try isShown(item) {
        news.changed.append(try face(item, phrases))
      } else {
        news.gone.append(row.id)
      }
    }
    if !isMore {
      for id in try outbox.pinned(after: since.pins) where !news.changed.contains(where: { $0.item.id == id }) {
        if let item = try mirror.item(id), try isShown(item) { news.changed.append(try face(item, phrases)) }
      }
    }
    return news
  }
  /// The system has these changes, and so the person can see them.
  func heard(_ anchor: Anchor) throws {
    if try mirror.epoch == anchor.epoch { try mirror.tell(anchor.seq) }
  }
}

/// Tells the system that what stood in the way is gone. It must not hear that while its own calls are still being
/// answered: those that end afterwards would sleep until the next time. So it is told when nothing is under way, and
/// once more a little later.
final class Bell {
  static let again: TimeInterval = 4
  static let patience: TimeInterval = 20

  private let lock = NSLock()
  private var calls = 0
  private var isRinging = false
  private var isAsked = false
  private let ring: () async -> Void
  private let sleep: (TimeInterval) async throws -> Void

  init(
    sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) },
    ring: @escaping () async -> Void
  ) { (self.sleep, self.ring) = (sleep, ring) }

  func begins() { lock.withLock { calls += 1 } }
  func ends() { lock.withLock { calls -= 1 } }

  /// One at a time: who asks while it rings is heard with the next round.
  func call() async {
    let isFirst = lock.withLock { () -> Bool in
      isAsked = true
      defer { isRinging = true }
      return !isRinging
    }
    guard isFirst else { return }
    while lock.withLock({
      defer { isAsked = false }
      if !isAsked { isRinging = false }
      return isAsked
    }) {
      var waited: TimeInterval = 0
      while lock.withLock({ calls > 0 }), waited < Self.patience {
        try? await sleep(0.2)
        waited += 0.2
      }
      await ring()
      try? await sleep(Self.again)
      await ring()
    }
  }
}
