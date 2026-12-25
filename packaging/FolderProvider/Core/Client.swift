import Foundation

/// Carries one request. The tests have their own.
protocol Transport {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

final class WebTransport: NSObject, Transport, URLSessionTaskDelegate {
  private lazy var session: URLSession = {
    let settings = URLSessionConfiguration.ephemeral
    settings.urlCache = nil
    settings.httpCookieStorage = nil
    settings.httpMaximumConnectionsPerHost = 6
    return URLSession(configuration: settings, delegate: self, delegateQueue: nil)
  }()

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (body, answer) = try await session.data(for: request)
    guard let answer = answer as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (body, answer)
  }

  /// The server never sends anybody elsewhere. A hotel network does, and it would get the token.
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

/// The requests of a computer about one space. Every refusal is a `Refusal`; everything else that is thrown is a
/// broken connection. Nothing is repeated here but a request that met an old token: `Outbox` counts the attempts.
final class SpaceFolderClient {
  static let hostHeader = "x-soty-host-hash"
  static let mostCheckedSpaces = 100

  private let base: URL
  private let passes: PassStore
  private let hostHash: String
  private let transport: Transport

  /// `base` ends with the name of the function: `…/functions/v1/space-folder`.
  init(base: URL, passes: PassStore, hostHash: String = HostHash.current, transport: Transport = WebTransport()) {
    (self.base, self.passes, self.hostHash, self.transport) = (base, passes, hostHash, transport)
  }

  // Reading --------------------------------------------------------------------------------------

  /// `cursor` is that of the first page.
  func list(after: String? = nil, cursor: Int? = nil) async throws -> ListPage {
    var query: [URLQueryItem] = []
    if let after, let cursor {
      query = [.init(name: "after", value: after), .init(name: "cursor", value: String(cursor))]
    }
    return try await ask("GET", "/snapshot", query: query)
  }
  /// `missed`: `/check` had to say that the space went on, no signal did. The server counts these.
  func changes(epoch: String, since: Int, missed: Bool = false) async throws -> ChangesPage {
    var query = [URLQueryItem(name: "epoch", value: epoch), .init(name: "since", value: String(since))]
    if missed { query.append(.init(name: "missed", value: "true")) }
    return try await ask("GET", "/changes", query: query)
  }
  func download(_ item: String, contentV: String? = nil) async throws -> DownloadAnswer {
    try await ask("POST", "/download", ["id": item, "contentV": contentV].compactMapValues { $0 })
  }

  /// All the spaces of this computer in one question, without a pass of any of them. Empty: none is behind.
  static func check(
    _ spaces: [CheckedSpace], base: URL, hostHash: String = HostHash.current, transport: Transport
  ) async throws -> [CheckAnswer.Space] {
    var request = URLRequest(url: base.appendingPathComponent("check"))
    request.httpMethod = "POST"
    request.timeoutInterval = 30
    request.setValue(hostHash, forHTTPHeaderField: hostHeader)
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = try JSONEncoder().encode(["spaces": spaces])
    let (body, answer) = try await transport.send(request)
    if answer.statusCode == 204 { return [] }
    guard answer.statusCode == 200 else { throw Refusal(answer, body) }
    return try JSONDecoder().decode(CheckAnswer.self, from: body).spaces
  }

  // Changing -------------------------------------------------------------------------------------

  /// The server may work for 30 s on a folder of thousands of files that goes to the trash or comes back. Who hangs
  /// up before that never hears that it is done.
  static let longPatience: TimeInterval = 40
  /// A folder, a new name or place, a deletion.
  func change(_ intent: Outbox.Intent) async throws -> SpaceChange {
    let isLong = [.trash, .restore].contains(intent.route)
    return try read(
      await authorized("POST", intent.route.rawValue, body: intent.body, patience: isLong ? Self.longPatience : 30))
  }
  /// A new file or a new version: done already, or the parts are awaited.
  func upload(_ intent: Outbox.Intent) async throws -> UploadAnswer {
    try read(await authorized("POST", intent.route.rawValue, body: intent.body))
  }
  func sign(_ parts: [(n: Int, md5: String)], of upload: String) async throws -> SignedParts {
    struct Part: Encodable { let n: Int, md5: String }
    struct Question: Encodable { let id: String, parts: [Part] }
    return try await ask(
      "POST", "/uploads/parts", Question(id: upload, parts: parts.map { Part(n: $0.n, md5: $0.md5) }))
  }
  /// `parent`: where to put the file when its own folder is gone.
  func complete(_ upload: String, parent: String? = nil) async throws -> SpaceChange {
    // The storage puts a large file together.
    let question = ["id": upload, "parent": parent].compactMapValues { $0 }
    return try await ask("POST", "/uploads/complete", question, patience: 120)
  }
  func abort(_ upload: String) async throws {
    _ = try await authorized("POST", "/uploads/abort", body: JSONEncoder().encode(["id": upload]))
  }

  /// One part, straight to the storage. Its address is its whole permission: the token does not go there. The
  /// storage refuses a part that was damaged on the way.
  func put(_ part: Data, md5: String, to url: URL) async throws {
    guard let digest = Hex.bytes(md5, count: 16) else { throw ContentId.Failure.md5 }
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    request.timeoutInterval = 120
    request.setValue(digest.base64EncodedString(), forHTTPHeaderField: "content-md5")
    request.httpBody = part
    let (body, answer) = try await transport.send(request)
    switch answer.statusCode {
    case 200..<300: return
    case 408, 429, 500...: throw Refusal(status: answer.statusCode == 429 ? 429 : 503, code: nil, body: body)
    default: throw PartRefused(status: answer.statusCode)
    }
  }

  // The pass -------------------------------------------------------------------------------------

  /// When less than thirty days are left. The new token is on the disk before the server hears of it.
  func renewIfDue(now: Date) async throws {
    guard let next = try passes.nextToken(now: now) else { return }
    do {
      let pass: RenewedPass = try await ask("POST", "/token/renew", ["tokenHash": next.hash])
      try passes.renewed(with: next, until: pass.expiresAt.date)
    } catch let refusal as Refusal where refusal.verdict.step == .anotherToken {
      try passes.dropNextToken()
      throw refusal
    }
  }
  /// The folder is no longer on this computer. To have left already is fine too.
  func leave() async throws { _ = try await authorized("POST", "/unmount", body: nil) }

  // ----------------------------------------------------------------------------------------------

  private func ask<Answer: Decodable>(
    _ method: String, _ path: String, query: [URLQueryItem] = []
  ) async throws -> Answer {
    try read(await authorized(method, path, query: query, body: nil))
  }
  private func ask<Answer: Decodable>(
    _ method: String, _ path: String, _ body: some Encodable, patience: TimeInterval = 30
  ) async throws -> Answer {
    try read(await authorized(method, path, body: JSONEncoder().encode(body), patience: patience))
  }

  /// A success that cannot be read came from something on the way, a sign-in page of a network for one.
  private func read<Answer: Decodable>(_ body: Data) throws -> Answer {
    try JSONDecoder().decode(Answer.self, from: body)
  }

  /// The body of a success. After a 401 the other saved token is tried, then one that another process of Soty may
  /// have written meanwhile; only when there is none does the person have to sign in.
  private func authorized(
    _ method: String, _ path: String, query: [URLQueryItem] = [], body: Data?, patience: TimeInterval = 30
  ) async throws -> Data {
    let place = base.appendingPathComponent(String(path.dropFirst()))
    var address = URLComponents(url: place, resolvingAgainstBaseURL: false)!
    if !query.isEmpty { address.queryItems = query }
    var request = URLRequest(url: address.url!)
    request.httpMethod = method
    request.timeoutInterval = patience
    request.httpBody = body
    request.setValue(hostHash, forHTTPHeaderField: Self.hostHeader)
    if body != nil { request.setValue("application/json", forHTTPHeaderField: "content-type") }

    var refused: [Secret] = []
    /// A pass that was closed is as good as none, but the answer names the history of the space.
    var closed: Refusal?
    while let token = try passes.token(except: refused) {
      request.setValue("Bearer \(token.value)", forHTTPHeaderField: "authorization")
      let (body, answer) = try await transport.send(request)
      if (200..<300).contains(answer.statusCode) {
        try passes.answered(token)
        return body
      }
      let refusal = Refusal(answer, body)
      guard refusal.verdict.step == .signIn else { throw refusal }
      if refusal.details.epoch != nil { closed = refusal }
      refused.append(token)
    }
    throw closed ?? Refusal.unauthorized
  }
}
