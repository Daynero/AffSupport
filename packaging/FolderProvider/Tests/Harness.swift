import Foundation

// The tests of the core, as one program: `core-tests <folder of the examples> [names of tests]`. It needs no Xcode
// project, no screen and no network but the loopback. `rules.json` names, for every rule, the test that falls
// without it, and `prove-rules.mjs` takes the rules away one by one.

struct Broken: Error, CustomStringConvertible {
  let description: String
}
func check(_ condition: Bool, _ what: @autoclosure () -> String = "", line: Int = #line) throws {
  if !condition { throw Broken(description: "line \(line) \(what())") }
}
func same<T: Equatable>(_ got: T, _ wanted: T, _ what: @autoclosure () -> String = "", line: Int = #line) throws {
  if got != wanted { throw Broken(description: "line \(line) \(what()): \(got), and not \(wanted)") }
}
func failure(line: Int = #line, _ body: () async throws -> Void) async throws -> Error {
  do { try await body() } catch { return error }
  throw Broken(description: "line \(line): it was to fail")
}

struct Test {
  let name: String
  let body: (Place) async throws -> Void
}
var tests: [Test] = []
func test(_ name: String, _ body: @escaping (Place) async throws -> Void) {
  tests.append(Test(name: name, body: body))
}

typealias Fields = [String: Any]
var examplesFolder = URL(fileURLWithPath: "Examples")
func examples<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
  try JSONDecoder().decode(T.self, from: Data(contentsOf: examplesFolder.appendingPathComponent("\(name).json")))
}
func decode<T: Decodable>(_ fields: Any, as type: T.Type = T.self) throws -> T {
  try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: fields))
}
func fields(_ data: Data) -> Fields { (try? JSONSerialization.jsonObject(with: data)) as? Fields ?? [:] }

let epoch = "11111111-1111-4111-8111-111111111111"
let otherEpoch = "22222222-2222-4222-8222-222222222222"
let host = String(repeating: "a", count: 64)
let start = Date(timeIntervalSince1970: 1_800_000_000)
let day: TimeInterval = 86_400

func row(
  _ id: String, in parent: String = "root", _ kind: String = "file", seq: Int = 1, state: String = "active",
  name: String? = nil, contentV: String? = nil, metaV: Int = 1
) -> Fields {
  var fields: Fields = [
    "id": id, "parentId": parent, "kind": kind, "name": name ?? id, "title": name ?? id, "state": state,
    "metaV": metaV, "seq": seq
  ]
  if kind == "file" { fields["contentV"] = contentV ?? "v1" }
  return fields
}
func orNull(_ value: Any?) -> Any { value ?? NSNull() }
func gone(_ id: String, seq: Int) -> Fields { ["id": id, "state": "gone", "seq": seq] }
func files(_ count: Int, in parent: String = "root", prefix: String = "f", seq: Int = 1) -> [Fields] {
  (0..<count).map { row("\(prefix)\($0)", in: parent, seq: seq) }
}
func listPage(
  _ items: [Fields], cursor: Int, epoch: String = epoch, after: String? = nil, mayDelete: Bool = true,
  person: String = "person"
) -> Fields {
  [
    "epoch": epoch, "cursor": cursor, "after": orNull(after), "items": items, "rootId": "root", "role": "editor",
    "mayDelete": mayDelete, "mountId": "mount", "device": "device", "person": person
  ]
}
func changesPage(
  _ items: [Fields], prev: Int, seq: Int, more: Bool = false, epoch: String = epoch, mayDelete: Bool = true
) -> Fields {
  [
    "epoch": epoch, "prev": prev, "seq": seq, "more": more, "complete": true, "items": items, "role": "editor",
    "mayDelete": mayDelete, "channel": "space-folder:name", "channelHash": "hash"
  ]
}
func change(_ items: [Fields], prev: Int, seq: Int, complete: Bool = true, epoch: String = epoch) -> Fields {
  ["epoch": epoch, "prev": prev, "seq": seq, "complete": complete, "items": items, "item": orNull(items.last)]
}

/// A folder of its own for every test, and what the tests build in it.
final class Place {
  /// Of all the tests, and removed after the last one: a database may outlive the test that opened it.
  static let all = FileManager.default.temporaryDirectory.appendingPathComponent("soty-core-\(UUID().uuidString)")
  let folder = Place.all.appendingPathComponent(UUID().uuidString)
  init() throws { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }

  func file(_ name: String) -> URL { folder.appendingPathComponent(name) }
  func names() throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted() }

  func mirror() throws -> Mirror { try Mirror(folder: folder) }
  func mirror(_ rows: [Fields], cursor: Int = 10, mayDelete: Bool = true) throws -> Mirror {
    let mirror = try self.mirror()
    let page: ListPage = try decode(listPage(rows, cursor: cursor, mayDelete: mayDelete))
    try mirror.replace(with: page.items, from: page)
    return mirror
  }
  func outbox() throws -> Outbox { try Outbox(folder: folder) }
  func content(_ text: String) throws -> FileContent {
    let url = file("content-\(UUID().uuidString)")
    try Data(text.utf8).write(to: url)
    defer { try? FileManager.default.removeItem(at: url) }
    return try FileContent(of: url)
  }
  func passes(host: String = host) -> PassStore { PassStore(file: file("pass.json"), hostHash: host) }
  /// Signed in, with ninety days ahead.
  func signedIn() throws -> PassStore {
    let passes = self.passes()
    _ = try passes.create()
    try passes.granted(until: start.addingTimeInterval(90 * day))
    return passes
  }
  func client(_ server: FakeServer, passes: PassStore? = nil) throws -> SpaceFolderClient {
    SpaceFolderClient(
      base: FakeServer.base, passes: try passes ?? signedIn(), hostHash: host, transport: server)
  }
  func deletions(_ mirror: Mirror, flush: @escaping Durable.Flush = Durable.flush) throws -> Deletions {
    try Deletions(folder: file("deletions"), mirror: mirror, flush: flush)
  }
}

/// Answers with what it was given, in turn, and remembers what it was asked.
final class FakeServer: Transport {
  static let base = URL(string: "https://server.test/functions/v1/space-folder")!
  struct Asked {
    let request: URLRequest
    var path: String { request.url!.path.replacingOccurrences(of: FakeServer.base.path, with: "") }
    var query: [String: String] {
      let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
      return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
    }
    var token: String? { header("authorization")?.replacingOccurrences(of: "Bearer ", with: "") }
    var body: Fields { fields(request.httpBody ?? Data()) }
    func header(_ name: String) -> String? { request.value(forHTTPHeaderField: name) }
  }
  struct Answer {
    var status = 200
    var body = Data()
    var headers: [String: String] = [:]
    static func ok(_ fields: Fields) -> Answer {
      Answer(body: try! JSONSerialization.data(withJSONObject: fields))
    }
    static func refused(_ status: Int, _ code: String?, _ details: Fields = [:]) -> Answer {
      var fields = details
      fields["error"] = code
      return Answer(status: status, body: try! JSONSerialization.data(withJSONObject: fields))
    }
  }

  private(set) var asked: [Asked] = []
  private var answers: [(Asked) throws -> Answer]
  init(_ answers: Answer...) { self.answers = answers.map { answer in { _ in answer } } }
  init(_ answers: [(Asked) throws -> Answer]) { self.answers = answers }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let question = Asked(request: request)
    asked.append(question)
    guard !answers.isEmpty else { throw Broken(description: "asked once too often: \(question.path)") }
    let answer = try answers.removeFirst()(question)
    let head = HTTPURLResponse(
      url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers)!
    return (answer.body, head)
  }
}

@main
struct CoreTests {
  static func main() async {
    setvbuf(stdout, nil, _IOLBF, 0)
    signal(SIGPIPE, SIG_IGN)
    if CommandLine.arguments.count > 1 { examplesFolder = URL(fileURLWithPath: CommandLine.arguments[1]) }
    let wanted = Set(CommandLine.arguments.dropFirst(2))
    nameTests()
    contentTests()
    refusalTests()
    clientTests()
    mirrorTests()
    journalTests()
    outboxTests()
    deletionTests()
    courierTests()
    folderTests()
    boardTests()
    windowTests()
    lineTests()
    asideTests()
    keeperTests()
    unsentTests()
    guard Set(tests.map(\.name)).count == tests.count else {
      print("Two tests have one name")
      exit(1)
    }
    guard wanted.isSubset(of: tests.map(\.name)) else {
      print("No such test: \(wanted.subtracting(tests.map(\.name)).sorted())")
      exit(1)
    }
    if !wanted.isEmpty { tests.removeAll { !wanted.contains($0.name) } }
    var failed = 0
    for test in tests {
      do {
        try await test.body(try Place())
        print("ok      \(test.name)")
      } catch {
        failed += 1
        print("FAILED  \(test.name) | \(error)")
      }
    }
    print("\(tests.count) tests, \(failed) failed")
    try? FileManager.default.removeItem(at: Place.all)
    exit(failed == 0 ? 0 : 1)
  }
}
