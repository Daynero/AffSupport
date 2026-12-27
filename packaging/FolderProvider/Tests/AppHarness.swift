import Foundation

let anna = "aaaaaaaa-0000-4000-8000-000000000001"
let boris = "bbbbbbbb-0000-4000-8000-000000000002"
let studio = "11111111-0000-4000-8000-000000000001"
let archive = "22222222-0000-4000-8000-000000000002"

/// The Mac as the app sees it. Its folders are plain ones on the disk, and nothing in them moves by itself.
final class FakeMac: FolderMac {
  private let lock = NSRecursiveLock()
  let ground: URL
  private var known: [MacDomain] = []
  private var said: [String] = []
  private var told: [MacNotice] = []
  private var center: [String: MacNotice] = [:]

  /// Has the person pressed the button in the Finder, by the time the folder is there.
  var isLetIn = true
  /// So many attempts come before the system has seen the extension.
  var early = 0
  var addTrouble: Error?
  /// What the system does before a call about a trouble is over.
  var whileResolving: () -> Void = {}
  /// It takes no signal that a trouble is over.
  var isDeaf = false
  var removeTrouble: Error?
  /// Where the system lays what it had not handed over.
  var kept: URL?
  var pending: [String: [MacFile]] = [:]
  /// How far all of it is that goes up.
  var part: Double?
  /// The system does not say what is pending.
  var isSilent = false
  var here: [String: [MacFile]] = [:]
  var dates: [String: Date] = [:]
  /// These are open.
  var held: Set<String> = []
  var room: Int64 = 100 << 30
  var isLow = false
  /// Files whose content is only in the space.
  var distant: Set<String> = []
  var beforeRemoval: (String) -> Void = { _ in }

  init(_ ground: URL) { self.ground = ground }
  private func locked<T>(_ body: () throws -> T) rethrows -> T { try lock.withLock(body) }
  private func note(_ text: String) { locked { said.append(text) } }

  /// Everything that changes something or that the person sees.
  var did: [String] { locked { said } }
  func count(_ text: String) -> Int { did.filter { $0 == text }.count }
  var notices: [MacNotice] { locked { told } }
  /// What the person sees in the notices of the Mac now, by its id.
  var standing: [String: MacNotice] { locked { center } }
  func folder(_ domain: String) -> URL { ground.appendingPathComponent(domain) }
  func isKnown(_ domain: String) -> Bool { locked { known.contains { $0.id == domain } } }
  func set(_ domain: String, isEnabled: Bool) {
    locked { known = known.map { $0.id == domain ? .init(id: domain, isEnabled: isEnabled) : $0 } }
  }
  /// In the settings of the Mac.
  func lose(_ domain: String) { locked { known.removeAll { $0.id == domain } } }

  func domains() async throws -> [MacDomain] {
    locked {
      said.append("domains")
      return known
    }
  }
  func add(_ domain: String, name: String) async throws {
    try locked {
      said.append("add \(name)")
      if early > 0 {
        early -= 1
        throw MacEarly()
      }
      if let addTrouble { throw addTrouble }
      known.append(.init(id: domain, isEnabled: isLetIn))
      try FileManager.default.createDirectory(at: folder(domain), withIntermediateDirectories: true)
    }
  }
  func remove(_ domain: String, keepsAll: Bool) async throws -> URL? {
    beforeRemoval(domain)
    return try locked {
      if let removeTrouble { throw removeTrouble }
      said.append("remove \(domain)")
      known.removeAll { $0.id == domain }
      if keepsAll, let kept { try FileManager.default.moveItem(at: folder(domain), to: kept) }
      try? FileManager.default.removeItem(at: folder(domain))
      return kept
    }
  }
  func signal(_ domain: String) async { note("signal \(domain)") }
  func resolved(_ domain: String, _ trouble: MacTrouble) async -> Bool {
    note("resolved \(trouble)")
    whileResolving()
    return locked { !isDeaf }
  }
  func offerAgain(_ domain: String) async throws { note("offer \(domain)") }
  func handOver(_ domain: String, _ item: String) async throws -> Bool {
    if isSilent { throw Broken(description: "silent") }
    note("hand over \(item)")
    return isHere(folder(domain).appendingPathComponent(item))
  }

  func unsent(_ domain: String) async throws -> [MacFile] {
    try locked {
      if isSilent { throw Broken(description: "silent") }
      return pending[domain] ?? []
    }
  }
  func sent(_ domain: String) -> Double? { locked { part } }
  func onDisk(_ domain: String) async throws -> [MacFile] { locked { here[domain] ?? [] } }
  func place(_ domain: String, _ item: String?) async -> URL? {
    locked { isKnown(domain) ? item.map { folder(domain).appendingPathComponent($0) } ?? folder(domain) : nil }
  }
  func isHere(_ file: URL) -> Bool { locked { !distant.contains(file.lastPathComponent) } }
  func opened(_ file: URL) -> Date? { locked { dates[file.lastPathComponent] } }
  func evict(_ domain: String, _ item: String) async -> Bool {
    locked {
      if held.contains(item) { return false }
      said.append("evict \(item)")
      here[domain]?.removeAll { $0.id == item }
      return true
    }
  }
  func fetch(_ domain: String, _ item: String) async throws {
    locked {
      said.append("fetch \(item)")
      here[domain, default: []].append(.init(id: item, name: item))
    }
  }
  func freeRoom() -> Int64 { locked { room } }
  func isSparing() -> Bool { locked { isLow } }
  func stayAwake(_ isBusy: Bool) { if isBusy { note("awake") } }
  func show(_ file: URL) async { note("show \(file.lastPathComponent)") }
  func open(_ address: URL) async { note("open \(address.absoluteString)") }
  func askForNotices() async { note("notices") }
  func tell(_ notice: MacNotice) async {
    locked {
      told.append(notice)
      center[notice.id] = notice
    }
  }
  func withdraw(_ notice: String) async { locked { center[notice] = nil } }
}

final class FakeWire: FolderWire {
  private let lock = NSLock()
  private var all: [String] = []
  private func note(_ text: String) { lock.withLock { all.append(text) } }
  var said: [String] { lock.withLock { all } }
  func open(_ address: URL) { note("open \(address.absoluteString)") }
  func send(_ text: String) { note(text) }
  func close() { note("close") }
}

/// The app on one computer. `open` again is what follows when it was ended.
final class Home {
  let place: Place
  let clock = Clock()
  let space: FakeSpace
  let mac: FakeMac
  let wire = FakeWire()
  let cupboard: FolderCupboard
  private(set) var keeper: FolderKeeper
  private let person: URL
  private var number = 0

  init(_ place: Place, _ rows: [Fields] = [], key: String? = nil) {
    (self.place, space, mac) = (place, FakeSpace(rows), FakeMac(place.file("CloudStorage")))
    person = place.file("person")
    cupboard = FolderCupboard(group: place.file("group"), hostHash: host)
    keeper = Home.app(cupboard, mac, space, clock, person, Face.form, key, wire)
    let clock = self.clock
    space.clock = { clock.now }
  }
  func open(form: Int = Face.form, _ language: InterfaceLanguage = .uk, system: InterfaceLanguage = .en) {
    keeper = Home.app(cupboard, mac, space, clock, person, form, nil, wire, language, system)
  }
  private static func app(
    _ cupboard: FolderCupboard, _ mac: FakeMac, _ space: FakeSpace, _ clock: Clock, _ person: URL, _ form: Int,
    _ key: String?, _ wire: FakeWire, _ language: InterfaceLanguage = .uk, _ system: InterfaceLanguage = .en
  ) -> FolderKeeper {
    var world = FolderKeeper.World()
    world.clock = { clock.now }
    world.sleep = { clock.sleep($0) }
    world.chance = { 0 }
    (world.home, world.form, world.language, world.system) = (person, form, language, system)
    return FolderKeeper(cupboard: cupboard, mac: mac, transport: space, world: world, key: key, wire: wire)
  }

  static func domain(_ team: String = studio, _ who: String = anna) -> String {
    FolderRecord.domain(team: team, person: who)
  }
  func shelf(_ domain: String = Home.domain()) -> URL { cupboard.shelf(domain)!.folder }
  func board(_ domain: String = Home.domain()) throws -> Board {
    try Board(folder: shelf(domain).appendingPathComponent("board"))
  }
  func outbox(_ domain: String = Home.domain()) throws -> Outbox { try Outbox(folder: shelf(domain)) }
  /// Their content came from the space and lies on this disk.
  func lie(_ files: [MacFile], _ version: String = "v1") throws {
    mac.here[Self.domain()] = files
    for file in files { try outbox().setBase(of: file.id, to: version) }
  }

  @discardableResult
  func ask(
    _ action: FolderAsk.Action, _ who: String = anna, _ team: String? = studio, _ edit: (inout FolderAsk) -> Void = { _ in }
  ) async -> FolderReply {
    number += 1
    var ask = FolderAsk(
      id: UUID().uuidString.lowercased(), at: clock.now.timeIntervalSince1970 * 1000, action: action, person: who,
      team: team)
    edit(&ask)
    return await keeper.obey(ask)
  }
  /// As often as it takes until nothing is to be done.
  func settle(_ times: Int = 4) async {
    for _ in 0..<times {
      await keeper.tick()
      await keeper.rest()
    }
  }
  func later(_ seconds: TimeInterval, _ times: Int = 4) async {
    clock.now.addTimeInterval(seconds)
    await settle(times)
  }
  func connect(_ who: String = anna, _ team: String = studio, name: String = "Студія") async -> FolderReply {
    await ask(.connect, who, team) {
      ($0.base, $0.site) = (FakeServer.base, URL(string: "https://soty.test/team/\(team)"))
      ($0.space, $0.expiresAt) = (name, "2027-04-10T10:00:00.123456+00:00")
    }
  }
  func turnOn(_ who: String = anna, _ team: String = studio, name: String = "Студія") async throws {
    try check(await ask(.prepare, who, team).pass != nil, "nothing was prepared")
    try same(await connect(who, team, name: name), FolderReply())
    await keeper.rest()
    await settle()
  }
  func folder(_ domain: String = Home.domain(), line: Int = #line) async throws -> FolderBoard.Folder {
    let all = await keeper.board().folders
    guard let one = all.first(where: { "\($0.team)-\($0.person)" == domain }) else {
      throw Broken(description: "line \(line): no such folder")
    }
    return one
  }
  /// In the folder of the space.
  func put(_ name: String, _ text: String, _ domain: String = Home.domain()) throws {
    let file = mac.folder(domain).appendingPathComponent(name)
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: file)
  }
  /// What lies in the home folder of the person, by its path, without the notes.
  func aside() -> [String: String] {
    let all = person.appendingPathComponent("Soty – не надіслано")
    var found: [String: String] = [:]
    for path in FileManager.default.enumerator(atPath: all.path)?.compactMap({ $0 as? String }) ?? [] {
      if path.hasSuffix("Чому ці файли тут.txt") { continue }
      guard let bytes = FileManager.default.contents(atPath: all.appendingPathComponent(path).path) else { continue }
      found[path] = String(decoding: bytes, as: UTF8.self)
    }
    return found
  }
  func note() -> String? {
    let all = person.appendingPathComponent("Soty – не надіслано")
    let path = FileManager.default.enumerator(atPath: all.path)?.compactMap { $0 as? String }
      .first { $0.hasSuffix("Чому ці файли тут.txt") }
    return path.flatMap { try? String(contentsOf: all.appendingPathComponent($0), encoding: .utf8) }
  }
  /// Nothing can be written there.
  func block(_ isBlocked: Bool) throws {
    if isBlocked { try Data().write(to: person) } else { try FileManager.default.removeItem(at: person) }
  }
}
