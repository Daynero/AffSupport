import Foundation

/// A row as the Finder shows it.
struct Face: Equatable {
  /// Of all that `Extension/Item.swift` tells the system about a file. The system keeps what it was told, so whoever
  /// changes what is said there of an unchanged row, a new fact for a condition of Info.plist for one, raises this, and
  /// every file is offered once more. That costs a look at every file, and a new Soty alone is no reason for it.
  /// Not to be raised before `SpaceFolder.create` compares a file that may exist with what others did to it meanwhile:
  /// the system may offer the files before this Mac has heard of that, and a replaced one would come back as a copy.
  static let form = 1

  let item: SpaceItem
  /// The version of all that is here beside the content.
  let version: String
  /// It cannot be deleted from the folder: a catalogue, or a video one stands on.
  let isHeld: Bool
  /// The person may throw it away: everybody who has the right to delete, and within the hour who has brought it.
  let mayGo: Bool
  /// Of a folder: the catalogues in it.
  let catalogs: Int
  /// What the window before the deletion says; nil when there is none.
  let warning: String?
  /// The same in the other language: which of the two is shown, the conditions choose.
  let otherWarning: String?
  /// Its name in the trash of this Mac; nil when it is not there.
  let nameInBin: String?
  /// What the system is told.
  var filename: String {
    let name = nameInBin ?? item.name
    return item.kind == .catalog ? CatalogFile.onDisk(name) : name
  }
  /// Whether its content is to stay on this computer, by its own choice or by that of a folder it lies in; nil:
  /// nobody has chosen.
  let keep: Bool?
  /// The space may not have its content any more: see `keepLastCopies`.
  var isLastCopy = false

  /// Whether the system may empty the file when it wants room.
  ///
  /// The numbers are those of `NSFileProviderContentPolicy`: inherited, lazily, eagerly and kept.
  enum Hold: Int { case asFolder = 0, mayGo = 1, stays = 3 }
  var hold: Hold {
    if isLastCopy || keep == true { return .stays }
    return keep == nil ? .asFolder : .mayGo
  }

  /// Of the content. A folder has none, and the address of a catalogue never changes.
  var contentVersion: String { item.contentV ?? item.kind.rawValue }
  /// The end of `version` says that it lay in the trash when the system saw it last.
  static func isFromTrash(_ version: String) -> Bool { version.hasSuffix("t") }

  /// What the conditions of the windows and of the menu in Info.plist read.
  var facts: [String: Any] {
    // What happens is the heading of the window, and what to do or what stays is the line under it.
    func lines(_ text: String) -> (title: String, more: String) {
      guard let end = text.range(of: ". ", options: .backwards) else { return (text, "") }
      return (String(text[..<end.lowerBound]), String(text[end.upperBound...]))
    }
    let (warning, other) = (lines(warning ?? ""), lines(otherWarning ?? ""))
    let isInBin = nameInBin != nil
    return [
      "isCatalog": item.kind == .catalog, "isFolder": item.kind == .folder, "isInBin": isInBin,
      "isHeld": isHeld, "catalogs": catalogs, "isKept": keep == true,
      // Out of the trash of this Mac everybody may throw what they like: in Soty it has its seven days.
      "mayGo": mayGo || isInBin,
      "warning": warning.title, "warningMore": warning.more,
      "otherWarning": other.title, "otherWarningMore": other.more,
    ]
  }
}

/// From where the system asks for changes: a number of one history of the space, and one of this computer. The right to
/// delete is a part of it, for it is shown at every file and changes no row.
struct Anchor: Equatable {
  let epoch: String
  let seq: Int
  let pins: Int
  let mayDelete: Bool
  var text: String { "\(epoch):\(seq):\(pins):\(mayDelete ? 1 : 0)" }
  init(epoch: String, seq: Int, pins: Int, mayDelete: Bool = true) {
    (self.epoch, self.seq, self.pins, self.mayDelete) = (epoch, seq, pins, mayDelete)
  }
  init?(_ text: String) {
    let parts = text.split(separator: ":")
    guard parts.count == 4, let seq = Int(parts[1]), let pins = Int(parts[2]) else { return nil }
    self.init(epoch: String(parts[0]), seq: seq, pins: pins, mayDelete: parts[3] == "1")
  }
  func at(_ seq: Int, pins: Int) -> Anchor { Anchor(epoch: epoch, seq: seq, pins: pins, mayDelete: mayDelete) }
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
    let pin = try nearestPin(above(row.id))
    let stay = try outbox.stay(of: row.id)
    let version = "\(try mirror.mark(of: row.id)).\(max(pin?.at ?? 0, stay?.at ?? 0))\(bin == nil ? "" : "t")"
    let mayGo = try mirror.mayDelete || mirror.mayTakeAway([row.id], now: now)
    func made(isHeld: Bool, catalogs: Int, _ warning: ((Phrases) -> String)?) -> Face {
      Face(
        item: row, version: mayGo ? version : "r\(version)", isHeld: isHeld, mayGo: mayGo, catalogs: catalogs,
        warning: warning?(phrases), otherWarning: warning?(phrases.other), nameInBin: bin, keep: pin?.keep,
        isLastCopy: stay?.stay.isKept == true)
    }
    switch row.kind {
    case .catalog: return made(isHeld: true, catalogs: 0, \.catalog)
    case .file:
      let holders = try mirror.holders(of: row.id).map(\.title)
      return made(isHeld: !holders.isEmpty, catalogs: 0, holders.isEmpty ? nil : { $0.held(by: holders) })
    case .folder:
      let (count, first) = try mirror.catalogs(in: row.id)
      let names = first.map(\.title)
      return made(isHeld: false, catalogs: count, count == 0 ? nil : { $0.folder(count, first: names) })
    }
  }

  /// nil: the space has no such file. Asked from the journal when the mirror does not know it.
  func face(of id: String, _ phrases: Phrases) async throws -> Face? {
    // Nobody but this Mac knows of it, and so it can be told without a connection.
    if try mirror.item(id) == nil, let row = try shown(id) { return try face(row, phrases) }
    if try mirror.cursor == nil || mirror.item(id) == nil { _ = try await refresh() }
    if let row = try shown(id) { return try face(row, phrases) }
    if try isInBin(id) || notGone().contains(id) { throw Trouble.waits }
    return nil
  }
  /// The row as the system is to hear it; nil: it is not here, or nobody knows more of it than that.
  func shown(_ id: String) throws -> SpaceItem? {
    if try isBesideItsFolder(id) { return try outbox.inBin(id) }
    if let row = try mirror.item(id) { return try isShown(row) ? row : nil }
    guard try isInBin(id) || isLeftBehind(id), var row = try outbox.inBin(id) ?? outbox.kept(id) else { return nil }
    row.parentId = try row.parentId.map { try outbox.heir(of: $0, mirror) }
    return row
  }
  /// It went to the trash of this Mac by itself, and its folder went after it, here or elsewhere: the space knows only
  /// of the folder.
  func isBesideItsFolder(_ id: String) throws -> Bool {
    try mirror.item(id)?.state == .active && outbox.nameInBin(id) != nil && !mirror.isLive(id)
  }

  /// Soty has erased it, and it lies in the trash of this Mac still, by itself or with a folder: there it stays until
  /// the person empties the trash. The files of a folder may be erased before the folder is.
  func isInBin(_ id: String) throws -> Bool {
    try mirror.item(id) == nil && isInTrash(id)
  }

  /// In its folder, or in the trash of this Mac: by itself, or with a folder. What somebody else has thrown away is
  /// not here at all.
  private func isShown(_ row: SpaceItem) throws -> Bool {
    if try row.id == mirror.root || mirror.isLive(row.id) { return true }
    // What lies in a folder goes with it and stays `active`. The nearest one that was thrown away says where to.
    guard let top = try above(row.id).first(where: { try mirror.item($0)?.state == .trashed }) else { return false }
    return try outbox.nameInBin(top) != nil
  }
  private func nearestPin(_ places: [String]) throws -> (keep: Bool, at: Int)? {
    for place in places { if let pin = try outbox.pin(of: place) { return pin } }
    return nil
  }

  /// One page of a folder; the last id leads to the next one.
  func children(of folder: String, after id: String, _ phrases: Phrases) throws -> (faces: [Face], next: String?) {
    let rows = try mirror.children(of: folder, after: id, limit: Self.page)
    return (try rows.map { try face($0, phrases) }, rows.count == Self.page ? rows.last?.id : nil)
  }
  func trash(_ phrases: Phrases) throws -> [Face] {
    try outbox.binned().compactMap(shown).filter { $0.state == .trashed }
      .map { try face($0, phrases) }
  }
  /// What lies on this disk: the system keeps it up to date without a window that shows it. When it reads everything
  /// anew, it hears only here of what is kept in the trash.
  func workingSet(after id: String, _ phrases: Phrases) throws -> (faces: [Face], next: String?) {
    let ids = try outbox.onDisk(after: id, limit: Self.page)
    return (try ids.compactMap(shown).map { try face($0, phrases) }, ids.count == Self.page ? ids.last : nil)
  }

  enum Shelved {
    /// nil: the space itself.
    case folder(String?)
    case trash
    case workingSet
  }
  /// One page of what the system reads from the beginning.
  func list(_ shelved: Shelved, after id: String, _ phrases: Phrases) async throws -> (faces: [Face], next: String?) {
    if try anchor() == nil { _ = try await refresh() }
    guard let now = try anchor() else { throw Trouble.unreachable }
    let page: (faces: [Face], next: String?)
    switch shelved {
    case .trash: page = (try trash(phrases), nil)
    case .workingSet: page = try workingSet(after: id, phrases)
    case .folder(let folder):
      guard let place = try folder ?? mirror.root else { throw Trouble.unreachable }
      // An empty page would say that the folder is empty.
      if place != (try mirror.root), try await face(of: place, phrases) == nil { throw Ending.gone }
      if try isInBin(place) { throw Trouble.waits }
      page = try children(of: place, after: id, phrases)
    }
    // The server lets nobody throw away what they have not seen. Until something changes this list is all they have.
    if try mirror.told == 0 { try heard(now) }
    return page
  }

  /// «Зберігати на комп'ютері» or not, for these and for all that lies in them.
  func keep(_ ids: [String], _ keep: Bool) throws {
    let named = Set(ids)
    // The nearest choice holds, and an older one inside the folder would stay.
    let inside = try outbox.pinned(after: 0).filter { try above($0).contains(where: named.contains) }
    try outbox.pin(Array(named.union(inside)), keep: keep)
  }

  /// To make room, a file may lose its content only when the space can bring it again. What Soty has erased may lie
  /// here still, in the trash of this Mac or in a folder that was taken out of it, and this copy is the last one. So is
  /// what the space has refused.
  func mayLetGo(_ id: String) throws -> Bool {
    guard try mirror.isLive(id), try !outbox.isBehind(id), let version = try outbox.base(of: id) else { return false }
    return try mirror.item(id)?.contentV == version && nearestPin(above(id))?.keep != true
  }
  /// After a «not»: the files among these, and in the folders among these, that are to go from this disk.
  func toLetGo(in ids: [String]) async throws -> [String] {
    guard await mayMakeRoom() else { return [] }
    return try onDisk(in: ids).filter(mayLetGo)
  }

  /// The files among these, and in the folders among these, that lie on this disk.
  func onDisk(in ids: [String]) throws -> [String] {
    let named = Set(ids)
    var found: [String] = []
    var last = ""
    while true {
      let some = try outbox.downloaded(after: last, limit: Self.page)
      found += try some.filter { try above($0).contains(where: named.contains) }
      guard some.count == Self.page, let next = some.last else { return found }
      last = next
    }
  }

  /// nil: there is no list yet.
  func anchor() throws -> Anchor? {
    guard let epoch = try mirror.epoch, let seq = try mirror.cursor else { return nil }
    return Anchor(epoch: epoch, seq: seq, pins: try outbox.pins(), mayDelete: try mirror.mayDelete)
  }

  /// What the system asks for, after a look at the server. Without a connection the person still sees what was chosen
  /// here and what came with the answers to their own changes; without a pass the folder says so.
  func changes(since text: String, _ phrases: Phrases) async throws -> News? {
    do {
      _ = try await refresh()
    } catch {
      if Task.isCancelled || Verdict.of(error).step == .signIn { throw error }
    }
    // The list is of a new history, and the files on this disk are of the one before: read anew, the system would take
    // away all that is not in it. The app puts them aside first.
    if let since = Anchor(text), let epoch = try mirror.epoch, since.epoch != epoch {
      throw Journal.OtherHistory(epoch: epoch)
    }
    if let since = Anchor(text) { try forgetTaken(since) }
    var end: Date?
    var news: News?
    while true {
      try await keepLastCopies()
      let back = try await comingBack(since: Anchor(text)?.pins ?? 0)
      // The look itself may take longer than that.
      let now = world.clock()
      let isPatient = now < end ?? .distantFuture
      end = end ?? now.addingTimeInterval(Self.birth)
      news = try self.news(since: text, phrases, but: back, isPatient: isPatient)
      guard isPatient, let news, news.isMore, news.next.seq == Anchor(text)?.seq else { break }
      try await world.sleep(Self.look)
    }
    if let news, !news.gone.isEmpty { taken.withLock { $0 = Taken(ids: news.gone, seq: news.next.seq) } }
    return news
  }

  /// Something that has no number yet which the system knows. A file is known by its content: the space may call it
  /// otherwise, and lay it elsewhere. `but`: the one it was written into. The system knows that one, and is not to take
  /// it away meanwhile. `anew`: a file that has just begun to go to the space once more, and is read or waits for its
  /// folder first.
  enum Birth {
    case anew(String)
    case folder(String, but: String? = nil)
    case file(String, but: String? = nil)

    func isOf(_ row: SpaceRow) -> Bool {
      switch (self, row) {
      case (.anew(let known), .gone(let id, _)): return id == known
      case (.folder(let name, _), .item(let item)): return item.kind == .folder && ItemName.key(item.name) == name
      case (.folder(_, let known), .gone(let id, _)), (.file(_, let known), .gone(let id, _)): return id == known
      case (.file(let content, let known), .item(let item)):
        return item.id == known ? item.state == .trashed : item.contentV == content
      default: return false
      }
    }
  }
  /// The longest that the news wait for an answer. A long upload of the same content must not hold them back.
  static let birth: TimeInterval = 2
  /// The answer and the news go to the system on two ways, and this is what the first one has for its own.
  static let settling: TimeInterval = 0.5

  /// One call of the system, from its question until it has the answer. Does it hear of a new file in the news first,
  /// it lays that beside the one it asked about, and then sends the one it asked about once more: two files in the space.
  func answering(_ body: () async -> Void) async {
    let call = UUID()
    await Self.$call.withValue(call, operation: body)
    guard births.withLock({ $0[call] }) != nil else { return }
    try? await world.sleep(Self.settling)
    births.withLock { $0[call] = nil }
  }
  func bears(_ birth: Birth) {
    guard let call = Self.call else { return }
    births.withLock { $0[call, default: []].append(birth) }
  }
  func isGoingAnew(_ id: String) -> Bool {
    births.withLock { $0.values.contains { $0.contains { if case .anew(id) = $0 { true } else { false } } } }
  }
  private func isBeingBorn(_ row: SpaceRow) -> Bool {
    births.withLock { $0.values.contains { $0.contains { $0.isOf(row) } } }
  }

  struct Taken {
    var ids: [String] = []
    var seq = 0
  }
  /// The system asks from where the last answer ended, and so it has taken away what that named: nobody is to look for
  /// it on this disk later. Before that it may lie here still, and go to the trash with its folder.
  private func forgetTaken(_ since: Anchor) throws {
    let ids = taken.withLock { taken in
      guard since.seq >= taken.seq else { return [String]() }
      defer { taken = Taken() }
      return taken.ids
    }
    for id in ids {
      try outbox.said(id)
      // Meanwhile the person may have thrown it away here too, and then it lies in the trash of this Mac.
      if try shown(id) == nil { try outbox.setBase(of: id, to: nil) }
    }
  }

  /// nil: the anchor is of another history, or older than the list, and the system must read everything anew.
  /// `isPatient`: they end before what still waits for its answer.
  func news(
    since text: String, _ phrases: Phrases, but back: Set<String> = [], limit: Int = SpaceFolder.page,
    isPatient: Bool = false
  ) throws -> News? {
    guard let now = try anchor(), let since = Anchor(text), since.mayDelete == now.mayDelete,
      since.epoch == now.epoch, since.seq <= now.seq,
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
    if isPatient, let born = rows.first(where: { isBeingBorn($0.row) })?.mark {
      rows = rows.filter { $0.mark < born }
      isMore = true
    }
    let next = isMore ? now.at(rows.last?.mark ?? since.seq, pins: since.pins) : now
    var news = News(next: next, isMore: isMore)
    var gone: [String] = []
    for (row, _) in rows {
      if case .item = row, let item = try shown(row.id) {
        news.changed.append(try face(item, phrases))
      } else if try !isInBin(row.id) {
        gone.append(row.id)
      }
    }
    if !isMore {
      gone += try outbox.unsaid().filter { try !gone.contains($0) && shown($0) == nil && !isInBin($0) }
    }
    // Every kept file is looked at for this, so not without a reason.
    let left = gone.isEmpty ? [] : try notGone()
    news.gone = gone.filter { !left.contains($0) }
    // Their numbers are past, and nothing else would name them when there is no more to wait for.
    for id in gone where left.contains(id) { try outbox.leave(unsaid: id) }
    if !isMore {
      let known = Set(news.changed.map(\.item.id))
      let chosen = try outbox.pinned(after: since.pins)
      // What lies in such a folder and on this disk wears the badge too.
      let worn = try Set(chosen + (chosen.isEmpty ? [] : onDisk(in: chosen))).union(outbox.stayed(after: since.pins))
      for id in worn.sorted() where !known.contains(id) && !back.contains(id) {
        if let item = try shown(id) { news.changed.append(try face(item, phrases)) }
      }
    }
    return news
  }
  /// The system has these changes, and so the person can see them.
  func heard(_ anchor: Anchor) throws {
    guard try mirror.epoch == anchor.epoch else { return }
    // A file that went anew and came with the news lies here by itself, and does not go with the old one any more. The
    // system may be too busy to say so later. Not written down now, it is with the next news.
    try? outbox.stands { new in
      guard let row = try mirror.item(new) else { return false }
      return row.kind == .file && row.seq <= anchor.seq
    }
    try mirror.tell(anchor.seq)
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
