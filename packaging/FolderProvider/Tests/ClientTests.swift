import Foundation

private let granted: Fields = ["expiresAt": "2027-06-01T00:00:00.123456+00:00"]
/// Fewer than thirty of the ninety days are left.
private let late = start.addingTimeInterval(61 * day)

func clientTests() {
  passTests()
  requestTests()
}

private func passTests() {
  test("a secret never prints itself") { _ in
    let secret = Secret.random()
    var dumped = ""
    dump(["pass": Pass(token: secret, hostHash: host)], to: &dumped)
    for text in ["\(secret)", String(reflecting: secret), "\([secret])", dumped] {
      try check(!text.contains(secret.value), text)
    }
    try same(secret.value.count, 43)
    try check(Secret.random() != secret)
  }
  test("the page that asks for a pass gets only the hash") { place in
    let hash = try place.passes().create()
    let pass = try place.passes().read()
    try same(pass?.token.hash, hash)
    try check(pass?.token.value != hash)
    let mode = try FileManager.default.attributesOfItem(atPath: place.file("pass.json").path)[.posixPermissions]
    try same(mode as? Int, 0o600)
  }
  test("a pass from another computer opens nothing") { place in
    let passes = try place.signedIn()
    try check(try passes.token() != nil)
    try check(try place.passes(host: String(repeating: "b", count: 64)).token() == nil, "a copied disk")
    let unnamed = PassStore(file: place.file("unnamed.json"), hostHash: "")
    _ = try unnamed.create()
    try check(try unnamed.token() == nil, "a Mac that does not say who it is")
  }
  test("a fresh pass is not renewed") { place in
    let server = FakeServer()
    try await place.client(server).renewIfDue(now: start.addingTimeInterval(59 * day))
    try same(server.asked.count, 0)
  }
  test("the new token is on the disk before the server hears of it") { place in
    let old = try place.signedIn().token()
    let server = FakeServer([
      { asked in
        let next = try place.passes().read()?.next
        try check(next != nil, "nothing on the disk")
        try same(asked.body["tokenHash"] as? String, next?.hash)
        try same(asked.token, old?.value)
        try same(asked.path, "/token/renew")
        return .ok(granted)
      }
    ])
    try await place.client(server, passes: place.passes()).renewIfDue(now: late)
    let pass = try place.passes().read()
    try same(pass?.token, old, "the old one stays until the new one has worked")
    try check((pass?.expiresAt ?? late) > late.addingTimeInterval(PassStore.renewBefore))
  }
  test("a lost answer to a renewal shuts nobody out") { place in
    var hashes: [String?] = []
    let lost: (FakeServer.Asked) throws -> FakeServer.Answer = { asked in
      hashes.append(asked.body["tokenHash"] as? String)
      throw URLError(.networkConnectionLost)
    }
    let old = try place.signedIn().token()
    let server = FakeServer([
      lost,
      { asked in
        hashes.append(asked.body["tokenHash"] as? String)
        try same(asked.token, old?.value)
        return .refused(401, "UNAUTHORIZED")
      },
      { asked in
        hashes.append(asked.body["tokenHash"] as? String)
        try check(asked.token != old?.value, "the old token again")
        return .ok(granted)
      }
    ])
    let client = try place.client(server, passes: place.passes())
    _ = try await failure { try await client.renewIfDue(now: late) }
    try await client.renewIfDue(now: late)
    try same(Set(hashes).count, 1, "one new token, however often it is asked for")
    let pass = try place.passes().read()
    try same(pass?.token.hash, hashes[0])
    try check(pass?.next == nil)
  }
  test("after a renewal the new token goes first and the old one is forgotten") { place in
    let server = FakeServer(.ok(granted), .ok(changesPage([], prev: 1, seq: 1)))
    let client = try place.client(server)
    try await client.renewIfDue(now: late)
    let next = try place.passes().read()?.next
    _ = try await client.changes(epoch: epoch, since: 1)
    try same(server.asked.last?.token, next?.value)
    let pass = try place.passes().read()
    try same(pass?.token, next)
    try check(pass?.next == nil)
  }
  test("a new token that belongs to somebody is replaced by another") { place in
    let server = FakeServer(.refused(409, "TOKEN_USED"), .ok(granted))
    let client = try place.client(server)
    _ = try await failure { try await client.renewIfDue(now: late) }
    try await client.renewIfDue(now: late)
    let hashes = server.asked.map { $0.body["tokenHash"] as? String }
    try check(hashes[0] != hashes[1])
  }
  test("a token that another process of Soty has written is tried") { place in
    let old = try place.signedIn().token()
    let server = FakeServer([
      { _ in
        _ = try place.passes().create()
        return .refused(401, "UNAUTHORIZED")
      },
      { asked in
        try check(asked.token != old?.value)
        return .ok(changesPage([], prev: 1, seq: 1))
      }
    ])
    _ = try await place.client(server, passes: place.passes()).changes(epoch: epoch, since: 1)
    try same(server.asked.count, 2)
  }
  test("only the refusal of the token itself asks the person to sign in") { place in
    let page = FakeServer(.refused(401, nil))
    let client = try place.client(page)
    let strange = try await failure { _ = try await client.changes(epoch: epoch, since: 1) }
    try same(Verdict.of(strange), Verdict(step: .wait, counts: true))
    try same(page.asked.count, 1)

    let real = FakeServer(.refused(401, "UNAUTHORIZED"))
    let refused = try place.client(real)
    let error = try await failure { _ = try await refused.changes(epoch: epoch, since: 1) }
    try same(error as? Refusal, Refusal.unauthorized)
    try check(try place.passes().read() != nil, "the pass stays until the person signs in")

    let closed = FakeServer(.refused(403, "MOUNT_CLOSED", ["reason": "REPLACED", "epoch": otherEpoch]))
    let replaced = try place.client(closed)
    let answer = try await failure { _ = try await replaced.changes(epoch: epoch, since: 1) }
    try same(Verdict.of(answer).step, .signIn)
    try same((answer as? Refusal)?.details.epoch, otherEpoch, "it may be the last thing the server says")

    try place.passes().erase()
    let silent = FakeServer()
    let nobody = try place.client(silent, passes: place.passes())
    let none = try await failure { _ = try await nobody.changes(epoch: epoch, since: 1) }
    try same(none as? Refusal, Refusal.unauthorized)
  }
}

private func requestTests() {
  test("a request says who asks and where it stands") { place in
    let page = listPage([], cursor: 7)
    let server = FakeServer(
      .ok(page), .ok(page), .ok(changesPage([], prev: 7, seq: 7)), .ok(changesPage([], prev: 7, seq: 7)))
    let client = try place.client(server)
    _ = try await client.list()
    _ = try await client.list(after: "f/1", cursor: 7)
    _ = try await client.changes(epoch: epoch, since: 7)
    _ = try await client.changes(epoch: epoch, since: 7, missed: true)
    let token = try place.passes().token()
    for asked in server.asked {
      try same(asked.token, token?.value)
      try same(asked.header("x-soty-host-hash"), host)
      try same(asked.request.httpMethod, "GET")
    }
    try same(server.asked[0].request.url?.absoluteString, FakeServer.base.absoluteString + "/snapshot")
    try same(server.asked[1].query, ["after": "f/1", "cursor": "7"])
    try same(server.asked[2].query, ["epoch": epoch, "since": "7"])
    try same(server.asked[3].query, ["epoch": epoch, "since": "7", "missed": "true"])
  }
  test("the request of an intent goes out byte for byte") { place in
    let intent = try place.outbox().newFolder("t1", in: "root", named: "A/B", epoch: epoch, now: start)
    let server = FakeServer(.ok(change([row("a", "folder", seq: 11)], prev: 10, seq: 11)))
    let answer = try await place.client(server).change(intent)
    try same(server.asked[0].request.httpBody, intent.body)
    try same(server.asked[0].path, "/folders")
    try same(server.asked[0].request.httpMethod, "POST")
    try same(answer.item?.id, "a")
  }
  test("an upload is done at once or waits for its parts") { place in
    let content = try place.content("text")
    let intent = try place.outbox().newFile(
      "t1", in: "root", named: "a.txt", content: content, savedAt: "2027-01-15T10:00:00", epoch: epoch, now: start)
    var done = change([row("a", seq: 11)], prev: 10, seq: 11)
    done["done"] = true
    let server = FakeServer(
      .ok(["id": "u", "partSize": 16_777_216, "partCount": 1, "have": [Int]()]), .ok(done))
    let client = try place.client(server)
    guard case .plan(let plan) = try await client.upload(intent) else { throw Broken(description: "no plan") }
    try same(plan, UploadPlan(id: "u", partSize: 16_777_216, partCount: 1, have: []))
    guard case .done(let made) = try await client.upload(intent) else { throw Broken(description: "not done") }
    try same(made.seq, 11)
  }
  test("the whole computer is checked without a token in the header") { _ in
    let asked = CheckedSpace(token: Secret("t"), epoch: epoch, seq: 5, channelHash: "h")
    let behind: Fields = ["spaces": [["place": 0], ["place": 1, "error": "MOUNT_CLOSED"]]]
    let server = FakeServer(.init(status: 204), .ok(behind))
    let none = try await SpaceFolderClient.check([asked], base: FakeServer.base, hostHash: host, transport: server)
    try same(none, [])
    let some = try await SpaceFolderClient.check([asked], base: FakeServer.base, hostHash: host, transport: server)
    try same(some, [.init(place: 0, error: nil), .init(place: 1, error: "MOUNT_CLOSED")])
    try check(server.asked[0].token == nil)
    try same(server.asked[0].path, "/check")
    let sent = (server.asked[0].body["spaces"] as? [Fields])?.first
    try same(sent?["token"] as? String, "t")
    try same(sent?["seq"] as? Int, 5)
  }
  test("a part goes to the storage with its MD5 and without the token") { place in
    let address = URL(string: "https://storage.test/part?signature=1")!
    let server = FakeServer(.init(status: 200), .init(status: 403), .init(status: 503))
    let client = try place.client(server)
    let md5 = "d41d8cd98f00b204e9800998ecf8427e"
    try await client.put(Data(), md5: md5, to: address)
    try same(server.asked[0].header("content-md5"), "1B2M2Y8AsgTpgAmY7PhCfg==")
    try check(server.asked[0].token == nil)
    try check(server.asked[0].header("x-soty-host-hash") == nil)
    let old = try await failure { try await client.put(Data(), md5: md5, to: address) }
    try same(Verdict.of(old), Verdict(step: .askUploadAgain, counts: true), "the address has run out")
    let busy = try await failure { try await client.put(Data(), md5: md5, to: address) }
    try same(Verdict.of(busy), Verdict(step: .wait), "the storage is away")
  }
  test("a success that cannot be read is a broken connection") { place in
    let server = FakeServer(.init(status: 200, body: Data("<html>Sign in to the network".utf8)))
    let client = try place.client(server)
    let error = try await failure { _ = try await client.list() }
    try same(Verdict.of(error), Verdict(step: .wait))
  }
  test("nobody is sent to another address, and no cookie comes back") { _ in
    let server = try Loopback { port in
      "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:\(port)/stolen\r\nSet-Cookie: a=b; Path=/\r\n"
        + "Content-Length: 0\r\nConnection: close\r\n\r\n"
    }
    let web = WebTransport()
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(server.port)/snapshot")!)
    request.setValue("Bearer secret", forHTTPHeaderField: "authorization")
    for _ in 1...2 {
      let (_, answer) = try await web.send(request)
      try same(answer.statusCode, 302)
    }
    try same(server.heard.count, 2)
    try check(!server.heard.contains { $0.contains("/stolen") })
    try check(!server.heard.contains { $0.lowercased().contains("cookie:") })
  }
  test("a moment of the server is read with any fraction") { _ in
    try same(ServerTime.read("2027-01-15T08:00:00+00:00"), start)
    try same(ServerTime.read("2027-01-15T08:00:00.123456+00:00"), start)
    try same(ServerTime.read("2027-01-15T08:00:00.1Z"), start)
    try check(ServerTime.read("soon") == nil)
  }
}

/// Answers everybody on the loopback with the same bytes.
final class Loopback {
  let port: UInt16
  private let lock = NSLock()
  private var requests: [String] = []
  var heard: [String] {
    lock.lock()
    defer { lock.unlock() }
    return requests
  }

  init(_ answer: @escaping (UInt16) -> String) throws {
    let listener = socket(AF_INET, SOCK_STREAM, 0)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let isOpen = withUnsafeMutablePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { place -> Bool in
        guard bind(listener, place, size) == 0, listen(listener, 8) == 0 else { return false }
        return getsockname(listener, place, &size) == 0
      }
    }
    guard isOpen else { throw Broken(description: "no loopback: \(errno)") }
    port = UInt16(bigEndian: address.sin_port)
    let reply = Array(answer(port).utf8)
    Thread.detachNewThread { [self] in
      while true {
        let peer = accept(listener, nil, nil)
        guard peer >= 0 else { return }
        var bytes = [UInt8](repeating: 0, count: 65_536)
        let count = recv(peer, &bytes, 65_536, 0)
        lock.lock()
        requests.append(String(decoding: bytes.prefix(max(0, count)), as: UTF8.self))
        lock.unlock()
        _ = send(peer, reply, reply.count, 0)
        close(peer)
      }
    }
  }
}
