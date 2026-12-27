import CryptoKit
import Foundation

private struct Contents: Decodable {
  struct Size: Decodable {
    let size: Int64, partBytes: Int64, partCount: Int, lastPartStart: Int64, lastPartBytes: Int64, contentId: String
  }
  struct File: Decodable { let `repeat`: String, size: Int, md5s: [String], contentId: String }
  struct Refused: Decodable { let size: Int64, md5s: [String]?, why: String }
  let sizes: [Size]
  let files: [File]
  let refused: [Refused]
}

func contentTests() {
  test("the parts of a file and its content_id are those of packages/shared") { _ in
    for file in try examples("content-id", as: Contents.self).sizes {
      try same(ContentId.partSize(file.size), file.partBytes, "part of \(file.size)")
      try same(ContentId.partCount(file.size), file.partCount, "parts of \(file.size)")
      let last = try ContentId.range(file.size, part: file.partCount)
      try same(last.lowerBound, file.lastPartStart)
      try same(Int64(last.count), file.lastPartBytes)
      let md5s = (1...file.partCount).map {
        Hex.text(Insecure.MD5.hash(data: Data("soty:\(file.size):\($0)".utf8)))
      }
      try same(ContentId.of(file.size, md5s: md5s), file.contentId, "id of \(file.size)")
    }
  }
  test("a real file has the content_id of the examples") { place in
    for (n, file) in try examples("content-id", as: Contents.self).files.enumerated() {
      let piece = Data(file.repeat.utf8)
      var bytes = Data(capacity: file.size + piece.count)
      while bytes.count < file.size { bytes.append(piece) }
      let url = place.file("content\(n)")
      try bytes.prefix(file.size).write(to: url)
      var read: Int64 = 0
      let content = try FileContent(of: url) { read = $0 }
      try same(content.md5s, file.md5s)
      try same(content.id, file.contentId)
      try same(content.size, Int64(file.size))
      try same(read, Int64(file.size), "the progress ends at the size")
    }
  }
  test("what cannot have a content_id is refused") { _ in
    for file in try examples("content-id", as: Contents.self).refused {
      let error = try await failure { _ = try ContentId.of(file.size, md5s: file.md5s ?? []) }
      let wanted: [String: ContentId.Failure] = ["size": .size, "part_count": .partCount, "md5": .md5]
      try same(error as? ContentId.Failure, wanted[file.why], "\(file)")
    }
  }
  test("a file that changes while it is read has no content_id") { place in
    let url = place.file("open")
    try Data(repeating: 7, count: 3 << 20).write(to: url)
    let error = try await failure {
      _ = try FileContent(of: url) { read in
        guard read == 1 << 20, let file = try? FileHandle(forWritingTo: url) else { return }
        _ = try? file.seekToEnd()
        try? file.write(contentsOf: Data([1]))
        try? file.close()
      }
    }
    try same(error as? ContentId.Failure, .fileChanged)
  }
}
