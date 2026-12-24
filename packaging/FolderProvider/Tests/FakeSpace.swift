import CryptoKit
import Foundation

/// A whole space with its storage, as DESIGN section 6 describes the server. It may lose any request on the way
/// there and any answer on the way back.
///
/// `/items/trash` and `/items/restore` are not on the real server yet: what they do here is read from the document.
final class FakeSpace: Transport {
  enum Loss { case request, answer }
  struct Upload {
    let id: String
    let op: String
    let body: Data
    var md5s: [Int: String] = [:]
    var isOver = false
    var asks: Fields { fields(body) }
    var size: Int64 { (asks["size"] as? NSNumber)?.int64Value ?? 0 }
  }

  private let lock = NSRecursiveLock()
  private(set) var rows: [String: Fields] = ["root": row("root", in: "", "folder", seq: 0)]
  private(set) var uploads: [String: Upload] = [:]
  private(set) var asked: [FakeServer.Asked] = []
  /// How often each part has come, by its address.
  private(set) var arrivals: [String: Int] = [:]
  private(set) var mostAtOnce = 0
  private var atOnce = 0
  private var seq: Int
  private var ops: [String: (body: Data, answer: Fields)] = [:]
  private var born = 0

  var epoch = FolderCore.epoch
  var mayDelete = true
  /// Which videos a catalogue holds.
  var catalogs: [String: [String]] = [:]
  /// By the number of the request, from 0.
  var lose: (Int, FakeServer.Asked) -> Loss? = { _, _ in nil }
  /// Instead of the answer, once each, by the path.
  var instead: [String: [FakeServer.Answer]] = [:]
  /// The parts of the next upload that is put together turn out to be damaged.
  var isSpoiled = false
  /// How long a part is on its way.
  var slowness: TimeInterval = 0

  init(_ rows: [Fields] = [], seq: Int = 10) {
    self.seq = seq
    for row in rows { self.rows[row["id"] as! String] = row }
  }

  // What the tests look at and do ------------------------------------------------------------------

  func count(_ path: String) -> Int { locked { asked.filter { $0.path == path }.count } }
  var puts: Int { locked { asked.filter { $0.request.httpMethod == "PUT" }.count } }
  func live(_ kind: String = "file") -> [Fields] {
    rows.values.filter { $0["kind"] as? String == kind && $0["state"] as? String == "active" && isLive($0) }
      .sorted { ($0["id"] as! String) < ($1["id"] as! String) }
  }
  func state(_ id: String) -> String? { rows[id]?["state"] as? String }
  func name(_ id: String) -> String? { rows[id]?["name"] as? String }

  /// Somebody else has changed something.
  func change(_ id: String, _ edit: Fields) { locked { _ = write([id], edit) } }
  func erase(_ id: String) {
    locked {
      seq += 1
      rows[id] = gone(id, seq: seq)
    }
  }
  /// A day has gone by without a part.
  func expire() { locked { for id in uploads.keys { uploads[id]!.isOver = true } } }

  // The wire ---------------------------------------------------------------------------------------

  private func locked<T>(_ body: () -> T) -> T { lock.withLock(body) }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let question = FakeServer.Asked(request: request)
    let isPart = request.httpMethod == "PUT"
    let loss = locked { () -> Loss? in
      asked.append(question)
      if isPart { atOnce += 1 }
      mostAtOnce = max(mostAtOnce, atOnce)
      return lose(asked.count - 1, question)
    }
    defer { if isPart { locked { atOnce -= 1 } } }
    if loss == .request { throw URLError(.networkConnectionLost) }
    if isPart, slowness > 0 { try await Task.sleep(nanoseconds: UInt64(slowness * 1e9)) }
    let answer = locked { self.answer(question) }
    if loss == .answer { throw URLError(.networkConnectionLost) }
    let head = HTTPURLResponse(
      url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers)!
    return (answer.body, head)
  }

  private func answer(_ asked: FakeServer.Asked) -> FakeServer.Answer {
    if asked.request.httpMethod == "PUT" { return take(asked) }
    if let first = instead[asked.path]?.first {
      instead[asked.path]!.removeFirst()
      return first
    }
    let body = asked.body
    switch asked.path {
    case "/snapshot":
      let all = rows.values.filter { $0["id"] as? String != "root" && $0["state"] as? String != "gone" }
      return .ok(listPage(all, cursor: seq, epoch: epoch, mayDelete: mayDelete))
    case "/changes":
      let since = Int(asked.query["since"] ?? "") ?? 0
      return .ok(changesPage(new(since), prev: since, seq: seq, epoch: epoch, mayDelete: mayDelete))
    case "/download":
      guard let row = rows[body["id"] as? String ?? ""], row["state"] as? String == "active" else {
        return .refused(404, "GONE")
      }
      return .ok(["item": row, "url": "https://storage.test/file", "expiresAt": "2027-01-15T10:00:00.123456+00:00"])
    case "/uploads/parts": return sign(body)
    case "/uploads/complete": return complete(body)
    case "/uploads/abort":
      guard let id = body["id"] as? String, let upload = uploads[id] else { return .refused(404, "UPLOAD_GONE") }
      if ops[upload.op] != nil { return .refused(409, "UPLOAD_DONE") }
      uploads[id]!.isOver = true
      return .ok([:])
    default: break
    }

    guard let op = body["op"] as? String, let bytes = asked.request.httpBody else {
      return .refused(400, "OP_REQUIRED")
    }
    if let done = ops[op] {
      guard done.body == bytes else { return .refused(409, "OP_REUSED") }
      return .ok(done.answer.merging(["done": true, "repeat": true]) { $1 })
    }
    if asked.path == "/uploads" { return open(op, bytes, body) }
    let answer: FakeServer.Answer
    switch asked.path {
    case "/folders": answer = newFolder(body)
    case "/items/update": answer = update(body)
    case "/items/trash": answer = trash(body)
    case "/items/restore": answer = restore(body)
    default: return .refused(404, nil)
    }
    if answer.status == 200 { ops[op] = (bytes, fields(answer.body)) }
    return answer
  }

  // Files ------------------------------------------------------------------------------------------

  private func open(_ op: String, _ bytes: Data, _ body: Fields) -> FakeServer.Answer {
    if let upload = uploads.values.first(where: { $0.op == op }) {
      guard upload.body == bytes else { return .refused(409, "OP_REUSED") }
      return upload.isOver ? .refused(409, "UPLOAD_EXPIRED") : plan(upload)
    }
    guard isFolder(body["parent"]) else { return .refused(404, "PARENT_GONE") }
    let upload = Upload(id: "u\(uploads.count + 1)", op: op, body: bytes)
    uploads[upload.id] = upload
    return plan(upload)
  }
  private func plan(_ upload: Upload) -> FakeServer.Answer {
    .ok([
      "id": upload.id, "partSize": try! ContentId.partSize(upload.size),
      "partCount": try! ContentId.partCount(upload.size), "have": upload.md5s.keys.sorted()
    ])
  }
  private func sign(_ body: Fields) -> FakeServer.Answer {
    guard let id = body["id"] as? String, let upload = uploads[id] else { return .refused(404, "UPLOAD_GONE") }
    if upload.isOver { return .refused(409, "UPLOAD_EXPIRED") }
    let parts = (body["parts"] as? [Fields] ?? []).compactMap { $0["n"] as? Int }
    return .ok([
      "parts": parts.filter { upload.md5s[$0] == nil }.map {
        ["n": $0, "url": "https://storage.test/\(id)/\($0)"] as Fields
      },
      "have": upload.md5s.keys.sorted()
    ])
  }
  private func take(_ asked: FakeServer.Asked) -> FakeServer.Answer {
    if let first = instead["PUT"]?.first {
      instead["PUT"]!.removeFirst()
      return first
    }
    let digest = Insecure.MD5.hash(data: asked.request.httpBody ?? Data())
    let place = asked.path.split(separator: "/").map(String.init)
    guard place.count == 2, let n = Int(place[1]), asked.header("content-md5") == Data(digest).base64EncodedString()
    else { return FakeServer.Answer(status: 400) }
    uploads[place[0]]?.md5s[n] = Hex.text(digest)
    arrivals[asked.path, default: 0] += 1
    return FakeServer.Answer()
  }
  private func complete(_ body: Fields) -> FakeServer.Answer {
    guard let id = body["id"] as? String, let upload = uploads[id] else { return .refused(404, "UPLOAD_GONE") }
    if let done = ops[upload.op] { return .ok(done.answer.merging(["repeat": true]) { $1 }) }
    if upload.isOver { return .refused(409, "UPLOAD_EXPIRED") }
    let md5s = upload.md5s.sorted { $0.key < $1.key }.map(\.value)
    guard md5s.count == (try! ContentId.partCount(upload.size)) else {
      return .refused(409, "PARTS_MISSING", ["have": upload.md5s.keys.sorted()])
    }
    let asks = upload.asks
    guard !isSpoiled, asks["contentId"] as? String == (try! ContentId.of(upload.size, md5s: md5s)) else {
      isSpoiled = false
      uploads[id]!.md5s = [:]
      return .refused(422, "CHECKSUM")
    }
    let parent = body["parent"] as? String ?? asks["parent"] as! String
    guard isFolder(parent) else { return .refused(404, "PARENT_GONE") }
    let answer = land(asks, in: parent)
    ops[upload.op] = (upload.body, answer)
    return .ok(answer)
  }
  private func land(_ asks: Fields, in parent: String) -> Fields {
    let content = asks["contentId"] as! String
    let name = asks["name"] as! String
    if let id = asks["itemId"] as? String, let old = rows[id], old["state"] as? String == "active" {
      if old["contentV"] as? String == content { return answer([], item: id, ["existing": true]) }
      if old["contentV"] as? String == asks["baseContentV"] as? String {
        return answer(write([id], ["contentV": content]), item: id)
      }
      let copy = create("file", in: old["parentId"] as! String, name, content)
      return answer([copy], item: id, ["conflict": rows[copy]!])
    }
    if asks["mayAlreadyExist"] as? Bool == true, let twin = holder(of: name, in: parent),
      rows[twin]!["contentV"] as? String == content
    {
      return answer([], item: twin, ["existing": true])
    }
    let id = create("file", in: parent, name, content)
    return answer([id], item: id)
  }

  // Rows -------------------------------------------------------------------------------------------

  private func newFolder(_ body: Fields) -> FakeServer.Answer {
    guard isFolder(body["parent"]) else { return .refused(404, "PARENT_GONE") }
    let id = create("folder", in: body["parent"] as! String, body["name"] as! String, nil)
    return .ok(answer([id], item: id))
  }
  private func update(_ body: Fields) -> FakeServer.Answer {
    guard let id = body["id"] as? String, let row = rows[id], row["state"] as? String == "active", isLive(row) else {
      return .refused(404, "GONE")
    }
    if let base = body["baseMetaV"] as? Int, base != row["metaV"] as? Int {
      return .refused(409, "VERSION_CHANGED", ["item": row])
    }
    if body["parent"] != nil, !isFolder(body["parent"]) { return .refused(404, "PARENT_GONE") }
    let parent = body["parent"] as? String ?? row["parentId"] as! String
    let name = free(body["name"] as? String ?? row["name"] as! String, in: parent, but: id)
    return .ok(answer(write([id], ["parentId": parent, "name": name, "metaV": row["metaV"] as! Int + 1]), item: id))
  }
  private func trash(_ body: Fields) -> FakeServer.Answer {
    guard mayDelete else { return .refused(403, "NO_DELETE") }
    let items = body["items"] as? [Fields] ?? []
    let ids = items.compactMap { $0["id"] as? String }
    if ids.count == 1, let holder = held(ids[0]) { return .refused(409, "IN_USE", ["catalogs": [holder]]) }
    if items.count == 1, let row = rows[ids[0]], row["contentV"] as? String != items[0]["baseContentV"] as? String {
      return .refused(409, "CHANGED_SINCE", ["item": row])
    }
    var lost: [String] = []
    for id in ids where rows[id] != nil {
      let inside = rows.values.filter { isIn($0, id) }.map { $0["id"] as! String }
      let kept = inside.filter { rows[$0]!["kind"] as? String == "catalog" || held($0) != nil }
      if kept.isEmpty, held(id) == nil {
        lost.append(id)
      } else {
        lost += inside.filter { rows[$0]!["kind"] as? String == "file" && held($0) == nil }
      }
    }
    return .ok(answer(write(lost, ["state": "trashed"]), item: nil))
  }
  private func restore(_ body: Fields) -> FakeServer.Answer {
    let ids = body["ids"] as? [String] ?? []
    guard ids.allSatisfy({ state($0) == "trashed" || state($0) == "active" }) else { return .refused(404, "GONE") }
    for id in ids where !isFolder(rows[id]!["parentId"]) { rows[id]!["parentId"] = "root" }
    return .ok(answer(write(ids.filter { state($0) == "trashed" }, ["state": "active"]), item: ids.first))
  }

  /// The change as the answer to the one who made it.
  private func answer(_ ids: [String], item: String?, _ more: Fields = [:]) -> Fields {
    let items = ids.map { rows[$0]! }
    return FolderCore.change(items, prev: seq - ids.count, seq: seq, epoch: epoch)
      .merging(["done": true, "item": orNull(item.flatMap { rows[$0] })]) { $1 }.merging(more) { $1 }
  }
  private func write(_ ids: [String], _ edit: Fields) -> [String] {
    for id in ids {
      seq += 1
      rows[id, default: row(id)].merge(edit) { $1 }
      rows[id]!["seq"] = seq
    }
    return ids
  }
  private func create(_ kind: String, in parent: String, _ name: String, _ content: String?) -> String {
    born += 1
    let id = "new\(born)"
    let name = free(name, in: parent, but: id)
    rows[id] = row(id, in: parent, kind, name: name, contentV: content)
    return write([id], [:])[0]
  }
  private func new(_ since: Int) -> [Fields] {
    rows.values.filter { $0["seq"] as! Int > since }.sorted { ($0["seq"] as! Int) < ($1["seq"] as! Int) }
  }

  private func holder(of name: String, in parent: String) -> String? {
    rows.values.first {
      $0["parentId"] as? String == parent && $0["state"] as? String == "active"
        && ItemName.key($0["name"] as! String) == ItemName.key(name)
    }?["id"] as? String
  }
  private func free(_ name: String, in parent: String, but id: String) -> String {
    let parts = (stem: (name as NSString).deletingPathExtension, ending: (name as NSString).pathExtension)
    var free = name
    var n = 1
    while let holder = holder(of: free, in: parent), holder != id {
      n += 1
      free = parts.ending.isEmpty ? "\(parts.stem) \(n)" : "\(parts.stem) \(n).\(parts.ending)"
    }
    return free
  }
  private func held(_ id: String) -> Fields? {
    let holder = catalogs.keys.sorted().first { catalogs[$0]!.contains(id) && state($0) == "active" }
    return holder.map { ["id": $0, "name": name($0)!] }
  }
  private func isLive(_ row: Fields) -> Bool {
    if row["id"] as? String == "root" { return true }
    guard row["state"] as? String == "active" else { return false }
    return rows[row["parentId"] as? String ?? ""].map(isLive) ?? false
  }
  private func isIn(_ row: Fields, _ id: String) -> Bool {
    if row["id"] as? String == id { return true }
    guard let above = rows[row["parentId"] as? String ?? ""] else { return false }
    return isIn(above, id)
  }
  private func isFolder(_ id: Any?) -> Bool {
    guard let row = rows[id as? String ?? ""] else { return false }
    return row["kind"] as? String == "folder" && isLive(row)
  }
}
