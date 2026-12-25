import Foundation
import SQLite3

protocol SQLValue {
  func bind(to statement: OpaquePointer, at place: Int32)
}
/// SQLite copies the bytes before the call returns.
private let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
extension Int: SQLValue {
  func bind(to statement: OpaquePointer, at place: Int32) { sqlite3_bind_int64(statement, place, Int64(self)) }
}
extension Double: SQLValue {
  func bind(to statement: OpaquePointer, at place: Int32) { sqlite3_bind_double(statement, place, self) }
}
extension String: SQLValue {
  func bind(to statement: OpaquePointer, at place: Int32) {
    sqlite3_bind_text(statement, place, self, Int32(utf8.count), copied)
  }
}
extension Data: SQLValue {
  func bind(to statement: OpaquePointer, at place: Int32) {
    _ = withUnsafeBytes { sqlite3_bind_blob(statement, place, $0.baseAddress, Int32($0.count), copied) }
  }
}

struct SQLRow {
  fileprivate let statement: OpaquePointer
  private func isNull(_ column: Int32) -> Bool { sqlite3_column_type(statement, column) == SQLITE_NULL }
  func int(_ column: Int32) -> Int { Int(sqlite3_column_int64(statement, column)) }
  func double(_ column: Int32) -> Double { sqlite3_column_double(statement, column) }
  func text(_ column: Int32) -> String? { sqlite3_column_text(statement, column).map { String(cString: $0) } }
  func data(_ column: Int32) -> Data? {
    guard !isNull(column) else { return nil }
    let count = Int(sqlite3_column_bytes(statement, column))
    return sqlite3_column_blob(statement, column).map { Data(bytes: $0, count: count) } ?? Data()
  }
}

/// One SQLite file. The app and its extension have it open at the same time.
final class Database {
  struct Failure: Error, Equatable {
    let code: Int32
    let message: String
    /// The file is not a database, or no longer one. A busy or a full disk is not that.
    var isRuined: Bool { [SQLITE_CORRUPT, SQLITE_NOTADB].contains(code & 0xff) }
  }

  private let handle: OpaquePointer
  private let lock = NSRecursiveLock()

  init(_ url: URL, readOnly: Bool = false) throws {
    var opened: OpaquePointer?
    let flags = readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
    let code = sqlite3_open_v2(url.path, &opened, flags | SQLITE_OPEN_FULLMUTEX, nil)
    guard code == SQLITE_OK, let opened else {
      sqlite3_close_v2(opened)
      throw Failure(code: code, message: "open")
    }
    handle = opened
    sqlite3_busy_timeout(handle, 5000)
  }
  deinit { sqlite3_close_v2(handle) }

  /// A committed line survives the loss of power, and a reader does not wait for a writer.
  func makeDurable() throws {
    for setting in ["journal_mode = wal", "synchronous = full", "fullfsync = 1"] {
      _ = try rows("pragma \(setting)") { _ in }
    }
  }

  var version: Int {
    get throws { try rows("pragma user_version") { $0.int(0) }.first ?? 0 }
  }
  func setVersion(_ version: Int) throws { try run("pragma user_version = \(version)") }

  func run(_ sql: String, _ values: SQLValue?...) throws { _ = try rows(sql, all: values) { _ in } }
  func rows<T>(_ sql: String, _ values: SQLValue?..., read: (SQLRow) throws -> T) throws -> [T] {
    try rows(sql, all: values, read: read)
  }
  func rows<T>(_ sql: String, all values: [SQLValue?], read: (SQLRow) throws -> T) throws -> [T] {
    lock.lock()
    defer { lock.unlock() }
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(handle, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else {
      throw failure()
    }
    defer { sqlite3_finalize(statement) }
    for (index, value) in values.enumerated() { value?.bind(to: statement, at: Int32(index + 1)) }
    var found: [T] = []
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: found.append(try read(SQLRow(statement: statement)))
      case SQLITE_DONE: return found
      default: throw failure()
      }
    }
  }

  /// All of it or nothing.
  func transaction<T>(_ body: () throws -> T) throws -> T {
    lock.lock()
    defer { lock.unlock() }
    try run("begin immediate")
    do {
      let result = try body()
      try run("commit")
      return result
    } catch {
      try? run("rollback")
      throw error
    }
  }

  private func failure() -> Failure {
    Failure(code: sqlite3_extended_errcode(handle), message: String(cString: sqlite3_errmsg(handle)))
  }

  enum Content: Equatable {
    case nothing
    case version(Int)
    case ruined
  }

  /// What lies there, without a change to it: opening a database for writing already changes some.
  static func content(of url: URL) throws -> Content {
    guard FileManager.default.fileExists(atPath: url.path) else { return .nothing }
    do {
      let database = try Database(url, readOnly: true)
      let tables = try database.rows("select count(*) from sqlite_master") { $0.int(0) }.first ?? 0
      let version = try database.version
      return version == 0 && tables == 0 ? .nothing : .version(version)
    } catch let failure as Failure where failure.isRuined {
      return .ruined
    }
  }

  /// Under another name, whole, with the lines SQLite has not moved into the file yet.
  static func setAside(_ url: URL) throws {
    let stem = url.deletingPathExtension().lastPathComponent
    let aside = "\(stem)-aside-\(UUID().uuidString.prefix(8)).\(url.pathExtension)"
    for tail in ["", "-wal", "-shm"] {
      let part = url.path + tail
      guard FileManager.default.fileExists(atPath: part) else { continue }
      let place = url.deletingLastPathComponent().appendingPathComponent(aside + tail)
      try FileManager.default.moveItem(atPath: part, toPath: place.path)
    }
  }
}
