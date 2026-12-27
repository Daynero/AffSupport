import CryptoKit
import Foundation

/// A whole space with its storage, as the edge function `space-folder` answers. It may lose any request on the way
/// there and any answer on the way back.
final class FakeSpace: Transport {
  enum Loss { case request, answer }
  private struct Thrown {
    let group: String
    let files: Int
    let at: Date
    var isConfirmed: Bool
  }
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
  /// Of what this Mac has changed: the number that somebody else gave it last. Its own changes surprise nobody.
  private var others: [String: Int] = [:]
  private var ops: [String: (body: Data, answer: Fields)] = [:]
  private var born = 0

  var epoch = FolderCore.epoch
  var mayDelete = true
  /// Which videos a catalogue holds.
  var catalogs: [String: [String]] = [:] {
    didSet { for (id, videos) in catalogs { rows[id]?["uses"] = videos } }
  }
  /// Which files a launch has, by its name.
  var launches: [String: [String]] = [:]
  /// And a task. One without a name is "".
  var tasks: [String: [String]] = [:]
  /// There is no room for what comes back from the trash.
  var isFull = false
  /// The size of what was erased and lies in the storage still, by its version.
  var erased: [String: Int64] = [:]
  /// So much room is left for what is being sent. What has come does not take any here.
  var room: Int64?
  var clock: () -> Date = { start }
  /// What each request to the trash has named, in the order they came.
  private(set) var trashed: [[String]] = []
  /// By the row that was named.
  private var thrown: [String: Thrown] = [:]
  /// By the number of the request, from 0.
  var lose: (Int, FakeServer.Asked) -> Loss? = { _, _ in nil }
  /// Instead of the answer, once each, by the path.
  var instead: [String: [FakeServer.Answer]] = [:]
  /// The parts of the next upload that is put together turn out to be damaged.
  var isSpoiled = false
  /// What happens on the computer while the server thinks.
  var meanwhile: (FakeServer.Asked) async -> Void = { _ in }
  /// How long a part is on its way.
  var slowness: TimeInterval = 0

  init(_ rows: [Fields] = [], seq: Int = 10) {
    self.seq = seq
    for row in rows { self.rows[row["id"] as! String] = row }
  }

  // What the tests look at and do ------------------------------------------------------------------

  /// The rows for a test that looks while the space is answering: `rows` by itself is not safe then.
  var rowsNow: [String: Fields] { locked { rows } }
  func count(_ path: String) -> Int { locked { asked.filter { $0.path == path }.count } }
  var puts: Int { locked { asked.filter { $0.request.httpMethod == "PUT" }.count } }
  func live(_ kind: String = "file") -> [Fields] {
    rows.values.filter { $0["kind"] as? String == kind && $0["state"] as? String == "active" && isLive($0) }
      .sorted { ($0["id"] as! String) < ($1["id"] as! String) }
  }
  func state(_ id: String) -> String? { rows[id]?["state"] as? String }
  func name(_ id: String) -> String? { rows[id]?["name"] as? String }

  /// Somebody else has changed something.
  func change(_ id: String, _ edit: Fields) {
    locked {
      _ = write([id], edit)
      others[id] = nil
      // Whoever has thrown it away last, it was not this Mac.
      if edit["state"] != nil { thrown[id] = nil }
    }
  }
  /// Somebody else has made these.
  func make(_ new: [Fields]) {
    locked { for row in new { rows[row["id"] as! String] = row } }
    for row in new { change(row["id"] as! String, [:]) }
  }
  func erase(_ id: String) {
    locked {
      seq += 1
      rows[id] = gone(id, seq: seq)
      others[id] = nil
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
    await meanwhile(question)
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
      // What lies in the trash of Soty can be loaded still.
      guard let row = rows[body["id"] as? String ?? ""], row["state"] as? String != "gone" else {
        return .refused(404, "GONE")
      }
      return .ok(["item": row, "url": "https://storage.test/file", "expiresAt": "2027-01-15T10:00:00.123456+00:00"])
    case "/unmount": return .ok([:])
    case "/check": return FakeServer.Answer(status: 204)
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
      return again(done.answer)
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
    if let size = erased[body["contentId"] as? String ?? ""] {
      guard (body["size"] as? NSNumber)?.int64Value == size else { return .refused(400, "BAD_UPLOAD") }
      if isFull { return .refused(409, "QUOTA", ["need": 5, "free": 0]) }
      let answer = land(body, in: body["parent"] as! String)
      ops[op] = (bytes, answer)
      return .ok(answer)
    }
    let upload = Upload(id: "u\(uploads.count + 1)", op: op, body: bytes)
    let kept = uploads.values.filter { !$0.isOver && ops[$0.op] == nil }.map(\.size).reduce(0, +)
    if let room, kept + upload.size > room { return .refused(409, "QUOTA", ["need": 5, "free": 0]) }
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
  /// Of a file only the first answer says that it was there already.
  private func again(_ answer: Fields) -> FakeServer.Answer {
    let isFile = (answer["item"] as? Fields)?["kind"] as? String == "file"
    return .ok(answer.filter { !isFile || $0.key != "existing" }.merging(["done": true, "repeat": true]) { $1 })
  }
  private func complete(_ body: Fields) -> FakeServer.Answer {
    guard let id = body["id"] as? String, let upload = uploads[id] else { return .refused(404, "UPLOAD_GONE") }
    if let done = ops[upload.op] { return again(done.answer) }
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
    if let id = asks["itemId"] as? String, let old = rows[id], old["state"] as? String != "gone" {
      if old["contentV"] as? String == content { return answer([], item: id, ["existing": true]) }
      let isOurs = isLive(old) || thrown.keys.contains { isIn(old, $0) }
      if isOurs, old["contentV"] as? String == asks["baseContentV"] as? String {
        return answer(write([id], ["contentV": content]), item: id)
      }
      // Also what somebody else has thrown away: it comes back into sight beside its place.
      let copy = create("file", in: nearestLive(old["parentId"] as! String), name, content)
      return answer([copy], item: id, ["conflict": rows[copy]!])
    }
    if let id = asks["itemId"] as? String, state(id) == "gone" {
      let copy = create("file", in: parent, name, content)
      return answer([copy], item: id, ["conflict": rows[copy]!])
    }
    if asks["mayAlreadyExist"] as? Bool == true, let twin = holder(of: name, in: parent),
      rows[twin]!["kind"] as? String == "file"
    {
      if rows[twin]!["contentV"] as? String == content { return answer([], item: twin, ["existing": true]) }
      let copy = create("file", in: parent, name, content)
      return answer([copy], item: twin, ["conflict": rows[copy]!])
    }
    let id = create("file", in: parent, name, content)
    return answer([id], item: id)
  }

  // Rows -------------------------------------------------------------------------------------------

  private func newFolder(_ body: Fields) -> FakeServer.Answer {
    guard isFolder(body["parent"]) else { return .refused(404, "PARENT_GONE") }
    if let twin = holder(of: body["name"] as! String, in: body["parent"] as! String),
      rows[twin]!["kind"] as? String == "folder"
    {
      return .ok(answer([], item: twin, ["existing": true]))
    }
    let id = create("folder", in: body["parent"] as! String, body["name"] as! String, nil)
    return .ok(answer([id], item: id))
  }
  private func update(_ body: Fields) -> FakeServer.Answer {
    guard let id = body["id"] as? String, let row = rows[id], state(id) != "gone" else { return .refused(404, "GONE") }
    // What lies in the trash, by itself or with a folder, changes neither its name nor its place.
    guard isLive(row) else { return .ok(answer([], item: id)) }
    if let base = body["baseMetaV"] as? Int, base != row["metaV"] as? Int {
      return .refused(409, "VERSION_CHANGED", ["item": row])
    }
    if body["parent"] != nil, !isFolder(body["parent"]) { return .refused(404, "PARENT_GONE") }
    let parent = body["parent"] as? String ?? row["parentId"] as! String
    let name = free(body["name"] as? String ?? row["name"] as! String, in: parent, but: id)
    return .ok(answer(write([id], ["parentId": parent, "name": name, "metaV": row["metaV"] as! Int + 1]), item: id))
  }
  /// Every row is judged by itself. One that stays keeps its whole folder, but a catalogue keeps only itself, its
  /// videos and the folders above.
  private func trash(_ body: Fields) -> FakeServer.Answer {
    let items = body["items"] as? [Fields] ?? []
    let ids = items.compactMap { $0["id"] as? String }
    let group = body["group"] as? String ?? ""
    guard (1...500).contains(ids.count), Set(ids).count == ids.count, !group.isEmpty else {
      return .refused(400, "BAD_FIELD", ["field": "items"])
    }
    trashed.append(ids)
    var lost: [(top: String, rows: [String], files: Int)] = []
    var refused: [Fields] = []
    for item in items {
      let id = item["id"] as! String
      guard let row = rows[id], isLive(row) else { continue }
      let isFolder = row["kind"] as? String == "folder"
      let inside = isFolder ? rows.values.filter { isIn($0, id) && isLive($0) } : [row]
      let kept = inside.compactMap { $0["kind"] as? String == "catalog" ? $0 : held($0["id"] as! String) }
      let base = item["baseContentV"] as? String
      if !mayDelete {
        refused.append(["id": id, "error": "NO_DELETE", "item": id])
      } else if base != nil && base != row["contentV"] as? String
        || inside.contains(where: { others[$0["id"] as! String] ?? $0["seq"] as! Int > item["seen"] as! Int })
      {
        refused.append(["id": id, "error": "CHANGED_SINCE", "item": row])
      } else {
        let files = inside.filter { $0["kind"] as? String == "file" && held($0["id"] as! String) == nil }
        if kept.isEmpty {
          lost.append((id, [id], files.count))
        } else {
          let names = Dictionary(kept.map { ($0["id"] as! String, $0["name"] as! String) }) { one, _ in one }
          let catalogs = names.sorted { $0.value < $1.value }.map { ["id": $0.key, "name": $0.value] }
          refused.append(["id": id, "error": "IN_USE", "catalogs": catalogs])
          if row["kind"] as? String == "folder" { lost += files.map { ($0["id"] as! String, [$0["id"] as! String], 1) } }
        }
      }
    }
    if lost.isEmpty, let first = refused.first {
      var details = first
      details["refused"] = refused
      return .refused(first["error"] as? String == "NO_DELETE" ? 403 : 409, first["error"] as? String, details)
    }
    let now = clock()
    let files = lost.reduce(0) { $0 + $1.files }
    let party = thrown.filter { id, one in
      state(id) == "trashed" && !one.isConfirmed && now.timeIntervalSince(one.at) < 600
    }.reduce(0) { $0 + $1.value.files }
    // Fewer than ten are never many, and so to agree to them agrees to nothing.
    let confirmed = body["confirmed"] as? Int ?? 0
    let isAgreed = confirmed >= max(files + party, 10)
    if !isAgreed, Deletions.isMany(files + party, of: live().count + party) {
      return .refused(409, "CONFIRM_MANY", ["files": files + party])
    }
    if isAgreed { for id in thrown.keys { thrown[id]!.isConfirmed = true } }
    for one in lost { thrown[one.top] = Thrown(group: group, files: one.files, at: now, isConfirmed: isAgreed) }
    let used = [("launch", launches), ("task", tasks)].flatMap { kind, all in
      all.sorted { $0.key < $1.key }.compactMap { name, files -> Fields? in
        let items = ids.filter { files.contains($0) }
        return items.isEmpty
          ? nil : ["kind": kind, "id": name, "name": orNull(name.isEmpty ? nil : name), "items": items]
      }
    }
    return .ok(
      answer(
        write(lost.flatMap(\.rows), ["state": "trashed"]), item: nil,
        ["group": group, "files": files, "refused": refused, "usedIn": used]))
  }
  private func restore(_ body: Fields) -> FakeServer.Answer {
    let group = body["group"] as? String
    guard (group == nil) != (body["ids"] == nil) else { return .refused(400, "BAD_FIELD", ["field": "ids"]) }
    let ids =
      body["ids"] as? [String] ?? thrown.filter { $0.value.group == group && state($0.key) == "trashed" }.keys.sorted()
    let there = ids.filter { state($0) == "trashed" || state($0) == "active" }
    // Also what went there with its folder, and with it all that is in it.
    let isBack = Dictionary(uniqueKeysWithValues: there.map { ($0, !isLive(rows[$0]!)) })
    if there.isEmpty { return .refused(404, "GONE") }
    if isFull { return .refused(409, "QUOTA", ["need": 5, "free": 0]) }
    for id in there where !isFolder(rows[id]!["parentId"]) { rows[id]!["parentId"] = "root" }
    let refused = ids.filter { !there.contains($0) }.map { ["id": $0, "error": "GONE"] as Fields }
    let back = there.filter { isBack[$0]! }
    return .ok(answer(write(back, ["state": "active"]), item: there.first, ["refused": refused]))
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
      others[id] = others[id] ?? rows[id]?["seq"] as? Int ?? 0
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
  private func nearestLive(_ folder: String) -> String {
    guard let row = rows[folder], !isLive(row) else { return rows[folder] == nil ? "root" : folder }
    return nearestLive(row["parentId"] as? String ?? "root")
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
