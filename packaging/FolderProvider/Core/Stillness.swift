import Foundation

/// Is a file finished? A program that renders for an hour writes into the folder all that time, and the system hands
/// over every state of it. Half of a video must not reach the space.
///
/// Who has the file open cannot be seen from the sandbox of the extension, so only its size and the time of its last
/// change count.
enum Stillness {
  /// For so long nothing may change. The number is still being measured with real programs.
  static let still: TimeInterval = 10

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
  }

  enum Verdict: Equatable {
    case send
    /// Look again after so many seconds.
    case wait(TimeInterval)
    /// What was handed over is not the file any more. The system will bring the new one.
    case stale
  }

  /// `given` is the copy the system has handed over, `live` the file in the folder; nil when it cannot be seen.
  /// `since` is the first look. A time from the future, from a camera with a wrong clock, says nothing, so such a
  /// file is watched from the first look on.
  static func judge(given: Look, live: Look?, first: Look?, since: Date, now: Date) -> Verdict {
    if let live, let first, live != first || live.size != given.size { return .stale }
    let changed = (live ?? given).changed
    let quiet = now.timeIntervalSince(changed <= since ? changed : since)
    return quiet >= still ? .send : .wait(still - max(0, quiet))
  }
}
