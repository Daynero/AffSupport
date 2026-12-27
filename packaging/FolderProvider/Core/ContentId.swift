import CryptoKit
import Foundation

/// The identity of a file's content: SHA-256 over the MD5 of its parts. The same rule is in
/// `packages/shared/src/team/space-storage.ts`, and `Examples/content-id.json` has the numbers both must give.
enum ContentId {
  static let scheme = "soty-space-content/1"
  static let part: Int64 = 16 << 20
  static let largePart: Int64 = 64 << 20
  /// A file strictly larger than this has large parts.
  static let largeFile: Int64 = 50 << 30
  static let largest: Int64 = 100 << 30

  enum Failure: Error, Equatable {
    case size
    case partCount
    case md5
    /// Somebody was writing into the file while it was being read.
    case fileChanged
  }

  static func partSize(_ total: Int64) throws -> Int64 {
    guard (0...largest).contains(total) else { throw Failure.size }
    return total > largeFile ? largePart : part
  }
  /// An empty file is still one empty part.
  static func partCount(_ total: Int64) throws -> Int {
    let size = try partSize(total)
    return max(1, Int((total + size - 1) / size))
  }
  /// The bytes of part `n`, counted from 1.
  static func range(_ total: Int64, part n: Int) throws -> Range<Int64> {
    guard try (1...partCount(total)).contains(n) else { throw Failure.partCount }
    let start = Int64(n - 1) * (try partSize(total))
    return start..<min(total, start + (try partSize(total)))
  }

  static func of(_ total: Int64, md5s: [String]) throws -> String {
    guard md5s.count == (try partCount(total)) else { throw Failure.partCount }
    guard md5s.allSatisfy({ Hex.bytes($0, count: 16) != nil }) else { throw Failure.md5 }
    let text = ([scheme, String(try partSize(total)), String(total)] + md5s).joined(separator: "\n")
    return Hex.text(SHA256.hash(data: Data(text.utf8)))
  }
}

struct FileContent: Equatable {
  let size: Int64
  let id: String
  /// Of every part, in lowercase hex: each goes with its part to the storage.
  let md5s: [String]

  /// Of a file that is not on this disk. Without the sums of its parts nothing can be sent.
  init(id: String, size: Int64) { (self.id, self.size, md5s) = (id, size, []) }

  /// Reads the whole file. `progress` hears how many bytes are behind.
  init(of file: URL, progress: (Int64) -> Void = { _ in }) throws {
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    let before = try Self.state(handle)
    let total = Int64(before.st_size)
    var md5s: [String] = []
    var done: Int64 = 0
    for n in 1...(try ContentId.partCount(total)) {
      var left = try ContentId.range(total, part: n).count
      var hash = Insecure.MD5()
      while left > 0 {
        let count = try autoreleasepool { () -> Int in
          let bytes = try handle.read(upToCount: min(left, 1 << 20)) ?? Data()
          hash.update(data: bytes)
          return bytes.count
        }
        guard count > 0 else { throw ContentId.Failure.fileChanged }
        left -= count
        done += Int64(count)
        progress(done)
      }
      md5s.append(Hex.text(hash.finalize()))
    }
    let after = try Self.state(handle)
    guard after.st_size == before.st_size, after.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec,
      after.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec
    else { throw ContentId.Failure.fileChanged }
    (size, self.md5s, id) = (total, md5s, try ContentId.of(total, md5s: md5s))
  }

  private static func state(_ handle: FileHandle) throws -> stat {
    var state = stat()
    guard fstat(handle.fileDescriptor, &state) == 0 else { throw Durable.Failure(step: "stat", code: errno) }
    return state
  }
}
