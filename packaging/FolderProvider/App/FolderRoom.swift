import Foundation

/// The room of a folder on this disk: what to let go, and what to bring.
enum FolderRoom {
  /// So much stays free whatever the person keeps.
  static let reserve: Int64 = 5 << 30
  static let limits: [String: Int?] = ["auto": nil, "10": 10, "50": 50, "100": 100, "200": 200]
  /// Smaller only in a trial of the beta, which has not the disk to go over ten real ones (package-beta-mac.sh).
  static var gigabyte: Int64 = 1_000_000_000
  static func bytes(_ gigabytes: Int) -> Int64 { Int64(gigabytes) * gigabyte }
  static func name(_ limit: Int?) -> String { limit.map(String.init) ?? "auto" }
  /// The walk through a space of a hundred thousand files is not done at every look.
  static let page = 200

  struct File: Equatable {
    let id: String
    let size: Int64
    let isKept: Bool
    var opened: Date?
  }

  /// When the content of a file was last read, or was laid on this disk. The disk writes only the first reading after a
  /// change down, so by that time alone all files of a folder are of one age, and the one that has just come would go.
  static func opened(_ file: URL) -> Date? {
    guard let times = try? file.resourceValues(forKeys: [.contentAccessDateKey, .attributeModificationDateKey]) else {
      return nil
    }
    return [times.contentAccessDate, times.attributeModificationDate].compactMap { $0 }.max()
  }

  /// Down to nine tenths, so that the next file does not start it all over. The longest not opened first; what was
  /// never opened is older than all. `evict` is false for a file that is open or was not sent: another one goes.
  /// Returns what lies on the disk after it.
  static func release(_ files: [File], limit: Int, evict: (String) async -> Bool) async -> Int64 {
    var used = files.reduce(0) { $0 + $1.size }
    guard used > bytes(limit) else { return used }
    let goal = bytes(limit) / 10 * 9
    let order = files.filter { !$0.isKept }.sorted {
      ($0.opened ?? .distantPast, $0.id) < ($1.opened ?? .distantPast, $1.id)
    }
    for file in order where used > goal {
      if await evict(file.id) { used -= file.size }
    }
    return used
  }
}

extension SpaceFolder {
  struct Kept: Equatable {
    /// Files that are to lie on this disk and do not, a few of them.
    var missing: [String] = []
    /// Of all of them.
    var need: Int64 = 0
    /// Of all that is to be here, and here it is.
    var kept: Int64 = 0
    /// Of the whole space.
    var space: Int64 = 0
  }

  /// `here`: the files on this disk. `isWhole`: as if the person had chosen to keep everything.
  func kept(here: Set<String>, isWhole: Bool = false, most: Int = FolderRoom.page) throws -> Kept {
    var sum = Kept()
    guard let root = try mirror.root else { return sum }
    var folders: [(id: String, isKept: Bool)] = [(root, try isWhole || outbox.pin(of: root)?.keep == true)]
    while let (folder, isKept) = folders.popLast() {
      var last = ""
      while true {
        let rows = try mirror.children(of: folder, after: last, limit: Self.page)
        for row in rows {
          let isChosen = try isWhole || outbox.pin(of: row.id)?.keep ?? isKept
          if row.kind == .folder { folders.append((row.id, isChosen)) }
          guard row.kind == .file else { continue }
          let size = row.size ?? 0
          sum.space += size
          if !isChosen { continue }
          if here.contains(row.id) {
            sum.kept += size
          } else {
            sum.need += size
            if sum.missing.count < most { sum.missing.append(row.id) }
          }
        }
        guard rows.count == Self.page, let next = rows.last?.id else { break }
        last = next
      }
    }
    return sum
  }

  /// Nothing is chosen but the whole space: that is the switch in the window of the folder.
  var isWhole: Bool { get throws { try mirror.root.flatMap { try outbox.pin(of: $0)?.keep } ?? false } }
  func isKept(_ id: String) throws -> Bool {
    for place in try above(id) { if let pin = try outbox.pin(of: place) { return pin.keep } }
    return false
  }
}
