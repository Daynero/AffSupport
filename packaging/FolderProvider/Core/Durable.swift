import Foundation

/// Files that must be whole after the power goes: written, flushed, and only then believed.
enum Durable {
  struct Failure: Error {
    let step: String
    let code: Int32
  }
  typealias Flush = (Int32) -> Bool

  /// `fsync` alone leaves the bytes in the cache of the drive. Not every volume knows F_FULLFSYNC.
  static let flush: Flush = { fcntl($0, F_FULLFSYNC) == 0 || fsync($0) == 0 }

  /// The old content or the new one, never a half. Readable by this person only.
  static func replace(_ url: URL, with data: Data, flush: Flush = Durable.flush) throws {
    let folder = url.deletingLastPathComponent()
    let draft = folder.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString)")
    do {
      let file = open(draft.path, O_CREAT | O_EXCL | O_WRONLY, 0o600)
      guard file >= 0 else { throw Failure(step: "create", code: errno) }
      defer { close(file) }
      try write(data, to: file)
      guard flush(file) else { throw Failure(step: "flush", code: errno) }
      guard rename(draft.path, url.path) == 0 else { throw Failure(step: "rename", code: errno) }
    } catch {
      unlink(draft.path)
      throw error
    }
    try flushFolder(folder, flush: flush)
  }

  /// At the end of the file. When it fails the file is as it was.
  static func append(_ data: Data, to url: URL, flush: Flush = Durable.flush) throws {
    let isNew = !FileManager.default.fileExists(atPath: url.path)
    let file = open(url.path, O_CREAT | O_APPEND | O_WRONLY, 0o600)
    guard file >= 0 else { throw Failure(step: "open", code: errno) }
    defer { close(file) }
    let before = lseek(file, 0, SEEK_END)
    do {
      try write(data, to: file)
      guard flush(file) else { throw Failure(step: "flush", code: errno) }
    } catch {
      _ = isNew ? unlink(url.path) : ftruncate(file, before)
      throw error
    }
    if isNew { try flushFolder(url.deletingLastPathComponent(), flush: flush) }
  }

  /// A new name is in the folder, and the folder has a cache of its own.
  private static func flushFolder(_ folder: URL, flush: Flush) throws {
    let handle = open(folder.path, O_RDONLY)
    guard handle >= 0 else { throw Failure(step: "open folder", code: errno) }
    defer { close(handle) }
    guard flush(handle) else { throw Failure(step: "flush folder", code: errno) }
  }

  private static func write(_ data: Data, to file: Int32) throws {
    try data.withUnsafeBytes { bytes in
      var done = 0
      while done < bytes.count {
        let written = Darwin.write(file, bytes.baseAddress! + done, bytes.count - done)
        if written < 0 && errno == EINTR { continue }
        guard written > 0 else { throw Failure(step: "write", code: errno) }
        done += written
      }
    }
  }

  /// One at a time among the processes of Soty: the app and its extension share these files.
  static func locked<T>(_ url: URL, _ body: () throws -> T) throws -> T {
    let file = open(url.path, O_CREAT | O_RDWR, 0o600)
    guard file >= 0 else { throw Failure(step: "open lock", code: errno) }
    defer { close(file) }
    while flock(file, LOCK_EX) != 0 {
      guard errno == EINTR else { throw Failure(step: "lock", code: errno) }
    }
    return try body()
  }
}
