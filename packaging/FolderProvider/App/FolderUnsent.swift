import Foundation

/// «3 файли не надіслано», while the folder works: when that is said, and about which files. What has just been put
/// there, what is on its way, and a network that is gone for a moment are not worth a notice.
struct FolderUnsent: Codable, Equatable {
  /// What the last notice was about.
  let items: [String]
  /// When it came, in seconds since 1970.
  let at: Double

  /// What only the person can end. A plan that is over is told at once.
  static let person: TimeInterval = 1800
  static let network: TimeInterval = 3600
  /// For a file that has no reason of its own, and between two notices about the same files.
  static let day: TimeInterval = 86_400
  /// Between any two: files that are refused one after another are one matter.
  static let pause: TimeInterval = 3600

  /// So long the whole folder may stand without a word; nil when it does not stand.
  private static func patience(_ connection: Board.Connection) -> TimeInterval? {
    switch connection {
    case .hold: return 0
    case .offline: return network
    case .signIn, .updateSoty: return person
    case .good, .removed, .otherHistory: return nil
    }
  }

  /// Empty as long as there is nothing to say. `since`: the connection is like this.
  static func toTell(_ files: [Unsent], _ connection: Board.Connection, since: Date, now: Date) -> [String] {
    let patience = Self.patience(connection)
    // An open file leaves by itself when its program closes it. The window says so.
    let files = files.filter { $0.code != "STILL_OPEN" }
    func stands(_ file: Unsent) -> Bool {
      let time = now.timeIntervalSince(file.since)
      if file.code != nil { return time >= person }
      if let patience, min(time, now.timeIntervalSince(since)) >= patience { return true }
      return file.isPutOff && time >= day
    }
    guard files.contains(where: stands) else { return [] }
    // One notice for all that has the same way out, also for what came a minute ago.
    return files.filter { $0.code != nil || patience != nil || stands($0) }.map(\.item).sorted()
  }

  /// A clock that was set back must not keep it silent until it has gone round again.
  static func isNews(_ items: [String], after told: FolderUnsent?, now: Date) -> Bool {
    if items.isEmpty { return false }
    guard let told else { return true }
    let time = now.timeIntervalSince1970 - told.at
    if (0..<pause).contains(time) { return false }
    return !(0..<day).contains(time) || !Set(items).isSubset(of: told.items)
  }
  func isOver(_ files: [Unsent]) -> Bool { Set(items).isDisjoint(with: files.map(\.item)) }
}
