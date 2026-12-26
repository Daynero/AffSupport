import Foundation

/// The app's side of the folders: turns them on, watches over them and takes them away. It decides; `FolderMac` does.
/// Until somebody has asked for a folder it asks the system nothing at all.
actor FolderKeeper {
  struct World {
    var clock: () -> Date = Date.init
    var sleep: (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }
    /// From 0 to 1: a thousand computers must not all do the same in one second.
    var chance: () -> Double = { .random(in: 0..<1) }
    var home = FileManager.default.homeDirectoryForCurrentUser
    var form = Face.form
    var language = InterfaceLanguage.ofSystem()
    var system = Speech.tables()
  }

  /// A new extension is not known to the system at once.
  static let adding: TimeInterval = 60
  static let again: TimeInterval = 60
  /// The system may have lost sight of a folder for a moment.
  static let missing: TimeInterval = 60
  static let looking: TimeInterval = 10
  static let counting: TimeInterval = 120
  static let waking: TimeInterval = 30
  static let checking: TimeInterval = 1800
  /// Between two times the system hears that the connection is there again, at first and at most.
  static let easing: (first: TimeInterval, last: TimeInterval) = (5, 600)
  /// A signal may still be on its way.
  static let late: TimeInterval = 10
  /// After a start and after a sleep: the network comes back, and what stood until then may be about to leave.
  static let calm: TimeInterval = 600

  private struct Queue: Equatable { let waiting: Int?, asked: [Int] }
  private struct Live {
    var record: FolderRecord
    /// What is written down about it cannot be read, and `record` is what is known without it.
    var isUnread = false
    var core: SpaceFolder?
    var state = Board.State()
    var listed: (cursor: Int, files: Int)?
    var unsent: [MacFile] = []
    /// The folder of each of them and of the folders that wait too, as the system has it.
    var places: [String: String] = [:]
    /// New files on their way up: the system does not name one that has never been sent.
    var new: [MacFile] = []
    /// Deleted here, and the server has not heard of it.
    var vanished: Set<String> = []
    /// Put back a moment ago: the system still names them among those on their way.
    var back: [String: Date] = [:]
    /// The system was asked to hand these over once more.
    var owed: Set<String> = []
    /// When these two were looked at, and what the queue was then.
    var newAt = Date.distantPast
    var newOf: Queue?
    var unsentAt = Date.distantPast
    /// When each of these was seen first; nil until the system has given its list once.
    var pending: [String: Date]?
    /// Files that wait for their turn, by the last count.
    var queued = 0
    var watchedAt = Date.distantPast
    var storage = FolderBoard.Storage()
    var countedAt = Date.distantPast
    /// To be kept on this computer, and not here yet.
    var missing: [String] = []
    /// Since when the system does not know the folder.
    var lostAt: Date?
    /// Every file was offered to the system again, though a full disk may not have let us write it down.
    var isOffered = false
    var leaveAt = Date.distantPast
    /// When to ask the server what is new.
    var askAt: Date? = .distantPast
    var isMissed = false
    var tidyAt = Date.distantPast
    var wokenAt = Date.distantPast
    var isToSignal = false
    /// When the system heard last that the connection is there again, and for how long it does not hear it once more.
    var easedAt = Date.distantPast
    var easing: TimeInterval = 0
    var channel: Journal.Channel?
    var heardAt = Date.distantPast
  }

  private let cupboard: FolderCupboard
  private let mac: FolderMac
  private let transport: Transport
  private let world: World
  private var words: FolderWords
  /// What the extension has been told of it.
  private var spoken: InterfaceLanguage?
  private var live: [String: Live] = [:]
  private var failed: FolderBoard.Failed?
  private var left: (at: Date, found: [FolderBoard.Aside]) = (.distantPast, [])
  private var gone: [FolderGone] = []
  private var jobs: [String: Task<Void, Never>] = [:]
  private var isLoaded = false
  private var isTicking = false
  private var line: FolderLine?
  private var wire: FolderWire?
  private var checkAt: Date?
  /// No notice about files that were not sent before this.
  private var calmUntil: Date?

  /// `key`: that of the site for the signals. Without it only `/check` says what is new.
  init(
    cupboard: FolderCupboard, mac: FolderMac, transport: Transport, world: World = World(), key: String? = nil,
    wire: FolderWire? = nil
  ) {
    (self.cupboard, self.mac, self.transport, self.world, self.wire) = (cupboard, mac, transport, world, wire)
    words = FolderWords(world.language)
    line = key.map(FolderLine.init(key:))
  }

  private var now: Date { world.clock() }

  // What the page asks ---------------------------------------------------------------------------

  func obey(_ ask: FolderAsk) async -> FolderReply {
    do {
      load()
      let isPlain = [ask.person, ask.team].compactMap { $0 }.allSatisfy {
        UUID(uuidString: $0) != nil && $0 == $0.lowercased()
      }
      guard isPlain else { throw FolderReply.Refused.invalid }
      return try await act(ask)
    } catch let refused as FolderReply.Refused {
      return FolderReply(error: refused)
    } catch {
      return FolderReply(error: .failed)
    }
  }

  private func act(_ ask: FolderAsk) async throws -> FolderReply {
    switch ask.action {
    case .signedIn:
      leaveOthers(ask.person)
      return FolderReply()
    case .signOut:
      cupboard.drop(person: ask.person)
      for (domain, one) in live where one.record.person == ask.person { try depart(domain, .signedOut) }
      return FolderReply()
    default: break
    }
    guard let team = ask.team else { throw FolderReply.Refused.invalid }
    let domain = FolderRecord.domain(team: team, person: ask.person)
    switch ask.action {
    case .prepare: return try prepare(domain, ask)
    case .connect:
      try await connect(domain, team, ask)
      return FolderReply()
    case .showAside:
      let mine = cupboard.left().filter { $0.team == team && $0.person == ask.person }
      guard let last = mine.last(where: { FolderAside.count(in: $0.folder) > 0 }) else {
        throw FolderReply.Refused.notFound
      }
      await mac.show(last.folder)
      return FolderReply()
    case .closeGone:
      try forgetGone(team, ask.person)
      return FolderReply()
    default: break
    }
    guard let one = live[domain] else { throw FolderReply.Refused.notFound }
    if one.record.leaving != nil {
      // Asked twice, and it is on its way.
      if ask.action == .turnOff { return FolderReply() }
      throw FolderReply.Refused.notFound
    }
    try await change(domain, ask)
    return FolderReply()
  }

  private func prepare(_ domain: String, _ ask: FolderAsk) throws -> FolderReply {
    if let one = live[domain] {
      let isIn = try cupboard.passes(domain)?.token() != nil && state(domain).connection != .signIn
      if one.record.leaving != nil || isIn { throw FolderReply.Refused.connected }
    }
    if failed?.team == ask.team, failed?.person == ask.person { failed = nil }
    let hash = try cupboard.prepare(domain, isFresh: ask.fresh == true, now: now)
    return FolderReply(
      pass: .init(installation: try cupboard.installation(), hostHash: cupboard.hash, tokenHash: hash))
  }

  private func connect(_ domain: String, _ team: String, _ ask: FolderAsk) async throws {
    guard let base = ask.base, let site = ask.site, let name = ask.space, !name.isEmpty,
      let until = ask.expiresAt.flatMap(ServerTime.read), let shelf = cupboard.shelf(domain)
    else { throw FolderReply.Refused.invalid }
    if live[domain]?.record.leaving != nil { throw FolderReply.Refused.failed }
    let old = live[domain]
    var record = old?.record ?? FolderRecord(team: team, person: ask.person, name: name, now: now)
    // The Finder goes on calling it what it was called when it was turned on.
    if !record.isAdded { record.name = name }
    do {
      // The record goes first: whatever is cut off after it, the app knows that there is something to take away.
      try cupboard.save(record)
      try shelf.save(.init(base: base, site: site, name: record.name))
      try cupboard.use(domain, until: until, now: now)
    } catch {
      if old == nil { try? cupboard.erase(domain) }
      throw error
    }
    failed = nil
    live[domain, default: Live(record: record)].record = record
    live[domain]?.askAt = now
    try? forgetGone(team, ask.person)
    // Another person had this computer until now.
    leaveOthers(ask.person)
    if record.isAdded {
      try? core(domain)?.board.change { $0.connection = .good }
      await mac.resolved(domain, .signIn)
      signal(domain)
    }
    look(at: domain)
  }

  private func leaveOthers(_ person: String) {
    for (domain, one) in live where one.record.person != person { try? depart(domain, .otherPerson) }
  }
  private func forgetGone(_ team: String, _ person: String) throws {
    let rest = gone.filter { !$0.isOf(team, person) }
    guard rest != gone else { return }
    try cupboard.save(rest)
    gone = rest
  }

  private func change(_ domain: String, _ ask: FolderAsk) async throws {
    guard let core = self.core(domain) else { throw FolderReply.Refused.failed }
    switch ask.action {
    case .show:
      if let item = ask.item {
        // A notice lives longer than its file, and the button beside a name opens nothing but that file.
        guard try core.mirror.isLive(item), let place = await mac.place(domain, item) else {
          throw FolderReply.Refused.notFound
        }
        return await mac.show(place)
      }
      var place: URL?
      if let file = ask.file { place = await mac.place(domain, file) }
      if place == nil { place = await mac.place(domain, nil) }
      guard let place else { throw FolderReply.Refused.failed }
      await mac.show(place)
    case .retry:
      guard let file = ask.file else { throw FolderReply.Refused.invalid }
      try core.outbox.retry(file)
      await mac.resolved(domain, .held)
      await mac.resolved(domain, .room)
      signal(domain)
    case .answer:
      let answers: [String: Deletions.Answer] = ["delete": .delete, "put-back": .putBack]
      guard let group = ask.group, let shown = ask.shown, let answer = ask.answer.flatMap({ answers[$0] }) else {
        throw FolderReply.Refused.invalid
      }
      _ = try core.deletions.answer(answer, to: group, shown: shown, now: now)
      signal(domain)
    case .dismiss:
      guard let kind = ask.kind.flatMap(Board.Kind.init(rawValue:)), let number = ask.number else {
        throw FolderReply.Refused.invalid
      }
      try core.board.dismiss(kind, item: ask.item, upTo: number)
    case .limit:
      guard let limit = ask.limit.flatMap({ FolderRoom.limits[$0] }) else { throw FolderReply.Refused.invalid }
      try edit(domain) { ($0.limit, $0.refused) = (limit, nil) }
      live[domain]?.countedAt = .distantPast
    case .keepWhole:
      guard let isOn = ask.on else { throw FolderReply.Refused.invalid }
      try await keepWhole(domain, core, isOn)
    case .freeUp:
      try edit(domain) { $0.refused = nil }
      run("free", domain) { await self.freeUp(domain, core) }
    case .turnOff:
      switch ask.when {
      case "aside": try depart(domain, .turnedOff, isToShow: true)
      case "sent":
        try edit(domain) { $0.isWaiting = true }
        await leaveIfSent(domain)
      default: throw FolderReply.Refused.invalid
      }
    case .stay: try edit(domain) { $0.isWaiting = false }
    default: throw FolderReply.Refused.invalid
    }
  }

  /// Something in a notice was pressed.
  func pressed(_ click: MacNotice.Click) async {
    switch click {
    case .address(let address): await mac.open(address)
    case .folder(let folder): await mac.show(folder)
    case .bringBack(let domain, let group):
      load()
      guard live[domain]?.record.leaving == nil, let core = self.core(domain) else { return }
      _ = try? core.outbox.wantBack(party: group)
      signal(domain)
    }
  }
  /// «Назва.sotycatalog» was opened in the Finder. Anybody can write such a file and send it, so nothing is opened for
  /// it but a page of a space that has its folder here.
  func openCatalog(_ content: Data) async {
    load()
    guard let line = String(bytes: content, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
      let address = URL(string: line), live.keys.contains(where: { site($0).map { Self.isIn($0, address) } ?? false })
    else { return }
    await mac.open(address)
  }

  // What the app does by itself -------------------------------------------------------------------

  /// Every two seconds, and after something has happened.
  func tick() async {
    guard cupboard.isUsed, !isTicking else { return }
    isTicking = true
    defer { isTicking = false }
    load()
    speakUp()
    cupboard.sweep(now: now)
    let known = try? await mac.domains()
    for stranger in known ?? [] where live[stranger.id] == nil && !read(stranger.id) { adopt(stranger) }
    for domain in live.keys.sorted() { await look(at: domain, known) }
    listen()
    if live.isEmpty { checkAt = nil } else { check() }
    mac.stayAwake(
      live.values.contains {
        !($0.unsent.isEmpty && $0.new.isEmpty) && $0.state.connection == .good && $0.record.leaving == nil
      })
  }

  /// Another language was chosen in Soty.
  func speak(_ language: InterfaceLanguage) { words = FolderWords(language) }
  /// The menu and the windows of the Finder are the extension's.
  private func speakUp() {
    let language = words.phrases.language
    guard spoken != language, (try? cupboard.speak(language, system: world.system)) != nil else { return }
    spoken = language
    for (domain, one) in live where one.record.isAdded && one.record.leaving == nil { signal(domain) }
  }

  /// The computer has slept, and nothing it knows about the connection is true.
  func awoke() {
    let steps = line?.awoke(now: now, chance: world.chance()) ?? []
    follow(steps)
    checkAt = now
    calmUntil = now.addingTimeInterval(Self.calm)
    for domain in live.keys { live[domain]?.askAt = now.addingTimeInterval(Self.waking * world.chance()) }
  }

  /// All that has been begun is done. For the tests.
  func rest() async { while let job = jobs.values.first { await job.value } }

  /// Once, and what could not be read then until it can.
  private func load() {
    if !isLoaded { gone = cupboard.gone() }
    for domain in isLoaded ? live.filter({ $0.value.isUnread }).map(\.key) : cupboard.domains { read(domain) }
    isLoaded = true
  }
  /// False: nothing is written down about it.
  @discardableResult
  private func read(_ domain: String) -> Bool {
    switch cupboard.written(domain) {
    case .record(let record): live[domain] = Live(record: record)
    case .nothing:
      live[domain] = nil
      return false
    case .unread:
      guard live[domain] == nil, var record = bare(domain) else { return true }
      record.name = cupboard.shelf(domain)?.settings()?.name ?? record.name
      (record.isListed, record.connection) = (true, .updateSoty)
      live[domain] = Live(record: record, isUnread: true)
    }
    return true
  }
  /// As much as its id says.
  private func bare(_ domain: String) -> FolderRecord? {
    let parts = [domain.prefix(36), domain.dropFirst(37)].map(String.init)
    guard parts.allSatisfy({ UUID(uuidString: $0) != nil }) else { return nil }
    var record = FolderRecord(team: parts[0], person: parts[1], name: "Soty", now: now)
    (record.isAdded, record.isEnabled) = (true, true)
    return record.domain == domain ? record : nil
  }

  /// The system has a folder of ours and nobody knows why. It goes the way of all folders.
  private func adopt(_ stranger: MacDomain) {
    guard var record = bare(stranger.id) else { return }
    record.isEnabled = stranger.isEnabled
    live[stranger.id] = Live(record: record)
    try? depart(stranger.id, .turnedOff)
  }

  private func look(at domain: String, _ known: [MacDomain]?) async {
    guard let one = live[domain], look(at: domain) else { return }
    if let known {
      guard let mine = known.first(where: { $0.id == domain }) else {
        // The person has taken it away in the settings of the Mac, and the system has kept what was not sent.
        guard let lostAt = one.lostAt else { return live[domain]!.lostAt = now }
        if now.timeIntervalSince(lostAt) >= Self.missing { run("leave", domain) { await self.forget(domain) } }
        return
      }
      live[domain]?.lostAt = nil
      if mine.isEnabled != one.record.isEnabled { try? edit(domain) { $0.isEnabled = mine.isEnabled } }
    }
    let core = one.isUnread ? nil : self.core(domain)
    guard let core else {
      // Nothing can be done for it, and nothing that is known of it says that it is over.
      if !one.isUnread { note(.updateSoty, of: domain) }
      return await askUnsent(domain, isBusy: false)
    }
    if heed(domain, core) { await serve(domain, core) }
  }

  /// What does not need the system. False: there is no folder yet, or no more.
  @discardableResult
  private func look(at domain: String) -> Bool {
    guard let one = live[domain] else { return false }
    if one.record.leaving != nil {
      if now >= one.leaveAt { run("leave", domain) { await self.leave(domain) } }
      return false
    }
    if !one.record.isAdded {
      run("add", domain) { await self.add(domain) }
      return false
    }
    return true
  }

  private func add(_ domain: String) async {
    let end = now.addingTimeInterval(Self.adding)
    while let record = live[domain]?.record, record.leaving == nil {
      do {
        try await mac.add(domain, name: record.name)
        try edit(domain) { ($0.isAdded, $0.form) = (true, self.world.form) }
        live[domain]?.askAt = now
        return
      } catch is MacEarly where now < end {
        try? await world.sleep(3)
      } catch {
        await fail(domain, Self.isRoom(error) ? .noRoom : .system)
        return
      }
    }
  }
  /// It has never been a folder, and there is nothing of the person in it.
  private func fail(_ domain: String, _ why: FolderBoard.Why) async {
    guard let record = live[domain]?.record else { return }
    failed = .init(team: record.team, person: record.person, why: why)
    _ = try? await mac.remove(domain, keepsAll: false)
    await forget(domain)
  }
  static func isRoom(_ error: Error) -> Bool {
    (error as? CocoaError)?.code == .fileWriteOutOfSpace || (error as? Durable.Failure)?.code == ENOSPC
      || (error as? POSIXError)?.code == .ENOSPC || (error as? FolderAside.Unfinished)?.isRoom == true
  }

  private func note(_ connection: Board.Connection, of domain: String) {
    if connection == live[domain]?.record.connection { return }
    try? edit(domain) { ($0.connection, $0.since) = (connection, self.now.timeIntervalSince1970) }
  }
  private func askUnsent(_ domain: String, isBusy: Bool) async {
    guard let one = live[domain], isBusy || now.timeIntervalSince(one.unsentAt) >= Self.looking else { return }
    if let unsent = try? await mac.unsent(domain) {
      let files = unsent.filter { !$0.isFolder && !$0.isComing }.map { file -> MacFile in
        // The ending of a catalogue is on this disk only.
        guard let row = try? one.core?.mirror.item(file.id), row.kind == .catalog else { return file }
        var file = file
        file.name = row.name
        return file
      }
      let known = live[domain]?.pending ?? [:]
      live[domain]?.unsent = files
      live[domain]?.places = Dictionary(
        unsent.filter { !$0.isComing }.compactMap { file in file.parent.map { (file.id, $0) } }) { one, _ in one }
      live[domain]?.pending = Dictionary(files.map { ($0.id, known[$0.id] ?? now) }) { one, _ in one }
    }
    // Every file of the queue is looked at for it: when their number has changed, and no more often than the rest.
    let asked = one.state.questions.map(\.files)
    let queue = Queue(waiting: try? one.core?.outbox.waiting(now: now), asked: asked)
    let isDue = now.timeIntervalSince(one.newAt) >= Self.looking || one.newOf != queue
    if isDue, let core = one.core, let vanished = try? core.leaving(live[domain]?.places ?? [:]).union(core.left()),
      let rows = try? core.board.state().problems, let new = try? await core.uploading(but: vanished, rows)
    {
      let known = Set(live[domain]?.unsent.map(\.id) ?? [])
      live[domain]?.new = new.filter { $0.parent != nil && !known.contains($0.item) && !$0.isForgotten }
        .map { .init(id: $0.item, name: $0.name, parent: $0.parent) }
      // What was written before the deletion may be on its way all the same.
      let going = Set(new.map(\.item))
      var back = one.back
      for id in one.vanished.subtracting(vanished) { back[id] = now }
      back = back.filter { !going.contains($0.key) && now.timeIntervalSince($0.value) < Self.late }
      live[domain]?.back = back
      live[domain]?.vanished = vanished
      live[domain]?.newAt = now
      live[domain]?.newOf = queue
    }
    live[domain]?.unsentAt = now
  }

  /// What the extension and the server have said. False: the folder goes.
  private func heed(_ domain: String, _ core: SpaceFolder) -> Bool {
    let state = self.state(domain)
    live[domain]?.state = state
    note(state.connection, of: domain)
    if let cursor = try? core.mirror.cursor, live[domain]?.listed?.cursor != cursor {
      live[domain]?.listed = (cursor, (try? core.mirror.fileCount()) ?? 0)
      if live[domain]?.record.isListed == false { try? edit(domain) { $0.isListed = true } }
    }
    switch state.connection {
    case .removed:
      if let record = live[domain]?.record, !record.isListed {
        failed = .init(team: record.team, person: record.person, why: .server)
      }
      let whys: [String: FolderRecord.Farewell] = ["SIGNED_OUT": .signedOut, "UNMOUNTED": .turnedOff]
      try? depart(domain, state.why.flatMap { whys[$0] } ?? .rightLost)
      return false
    case .otherHistory:
      try? depart(domain, .otherHistory)
      return false
    default: return true
    }
  }

  private func serve(_ domain: String, _ core: SpaceFolder) async {
    guard let one = live[domain] else { return }
    let (record, state) = (one.record, one.state)
    // The extension alone may have met the break, and the system leaves it at rest for many minutes after one.
    if one.askAt == nil, state.connection == .offline || state.connection == .hold {
      live[domain]?.askAt = now.addingTimeInterval(Self.again)
    }
    if let askAt = one.askAt, now >= askAt { run("ask", domain) { await self.ask(domain, core) } }
    if let wake = state.wake, now.timeIntervalSince1970 > wake + Self.waking,
      now.timeIntervalSince(one.wokenAt) >= Self.waking
    {
      live[domain]?.wokenAt = now
      signal(domain)
    }
    await ease(domain, core, state)
    if let address = try? core.board.toOpen(now: now), let site = site(domain), Self.isIn(site, address) {
      await mac.open(address)
    }
    if record.phase == .on, !record.isShown {
      try? edit(domain) { $0.isShown = true }
      if let ground = await mac.place(domain, nil) { await mac.show(ground) }
      await mac.askForNotices()
    }
    // The system asks about every file then, and reads every one that is here: not for each new Soty. In a folder that
    // is switched off it does nothing, and does not say so.
    if record.form != world.form, record.isEnabled, live[domain]?.isOffered == false,
      (try? await mac.offerAgain(domain)) != nil
    {
      live[domain]?.isOffered = true
      try? edit(domain) { $0.form = self.world.form }
    }

    let isBusy = state.waiting > 0 || !state.problems.isEmpty || !one.unsent.isEmpty || !one.new.isEmpty
    await askUnsent(domain, isBusy: isBusy)
    await remind(domain, core)
    if record.isWaiting { await leaveIfSent(domain) }
    await tell(domain, core, state)
    if now.timeIntervalSince(one.watchedAt) >= Self.again {
      live[domain]?.watchedAt = now
      run("watch", domain) { await self.watch(domain, core) }
    }
    if now >= one.tidyAt {
      live[domain]?.tidyAt = now.addingTimeInterval(SpaceFolder.tidying)
      run("tidy", domain) { await self.tidy(domain, core) }
    }
    if record.isEnabled, now.timeIntervalSince(one.countedAt) >= Self.counting {
      live[domain]?.countedAt = now
      run("count", domain) { await self.count(domain, core) }
    }
  }

  /// The connection is there again. The system waits longer after every break, and would send the files only then.
  /// A server that answers and breaks down in turns would be asked about every file each time, so the pause grows.
  private func ease(_ domain: String, _ core: SpaceFolder, _ state: Board.State) async {
    guard state.connection == .good, let easeAt = state.easeAt, now.timeIntervalSince1970 >= easeAt,
      let one = live[domain]
    else { return }
    let quiet = now.timeIntervalSince(one.easedAt)
    guard quiet >= one.easing else { return }
    live[domain]?.easing = quiet > 2 * Self.easing.last ? Self.easing.first : min(2 * one.easing, Self.easing.last)
    live[domain]?.easedAt = now
    // The system may ask before this call is over, and what the board hears then has a time of its own, and stays.
    try? core.board.change { if $0.easeAt == easeAt { $0.easeAt = nil } }
    guard await mac.resolved(domain, .offline) else {
      try? core.board.change { $0.easeAt = min($0.easeAt ?? easeAt, easeAt) }
      return
    }
    signal(domain)
  }

  /// The system believes that it has sent them. Once is enough: it writes the wish down.
  private func remind(_ domain: String, _ core: SpaceFolder) async {
    guard let owed = try? core.owed(), let asked = live[domain]?.owed else { return }
    live[domain]?.owed.formIntersection(owed)
    for id in owed.subtracting(asked) {
      guard let isHere = try? await mac.handOver(domain, id) else { continue }
      live[domain]?.owed.insert(id)
      // There is nothing left to send.
      if !isHere { try? core.outbox.catchesUp(id) }
    }
  }

  static func isIn(_ site: URL, _ address: URL) -> Bool {
    guard address.absoluteString.hasPrefix(site.absoluteString) else { return false }
    let rest = address.absoluteString.dropFirst(site.absoluteString.count)
    return rest.isEmpty || "/?#".contains(rest.first!)
  }

  private func ask(_ domain: String, _ core: SpaceFolder) async {
    let isMissed = live[domain]?.isMissed ?? false
    live[domain]?.askAt = nil
    live[domain]?.isMissed = false
    do {
      // First the answer, then `live`: written in one line, all that was decided about the folder while the server was
      // being asked would be overwritten with what was there before.
      let channel = try await core.refresh(missed: isMissed)
      live[domain]?.channel = channel
      if let cursor = try core.mirror.cursor, try cursor > core.mirror.told { signal(domain) }
    } catch {
      // Only the person can end a missing pass, and `connect` asks at once.
      let pause = Verdict.of(error).step == .signIn ? Self.checking : Self.again
      live[domain]?.askAt = now.addingTimeInterval(pause)
    }
  }
  /// The pass is renewed here too, when the extension has not run for a month.
  private func tidy(_ domain: String, _ core: SpaceFolder) async {
    guard let settled = try? await core.tidy() else { return }
    if let again = settled.again { live[domain]?.tidyAt = again }
    if settled.isNews {
      await mac.resolved(domain, .room)
      signal(domain)
    }
  }

  /// One at a time, and once more for what came meanwhile.
  private func signal(_ domain: String) {
    live[domain]?.isToSignal = true
    run("signal", domain) {
      while self.live[domain]?.isToSignal == true {
        self.live[domain]?.isToSignal = false
        await self.mac.signal(domain)
      }
    }
  }

  // The way out ----------------------------------------------------------------------------------

  private func depart(_ domain: String, _ why: FolderRecord.Farewell, isToShow: Bool = false) throws {
    guard let record = live[domain]?.record, record.leaving == nil else { return }
    let place = self.aside(record.name)
    try edit(domain) { $0.leaving = .init(why: why, aside: place, isToShow: isToShow) }
    look(at: domain)
  }

  /// Two spaces may have one name and leave in one minute, and each has its own folder and its own note.
  private func aside(_ space: String) -> URL {
    let day = WallClock.text(now).prefix(16).replacingOccurrences(of: "T", with: " ")
    // A name of the disk holds 255 bytes, no slash, and is hidden behind a dot.
    var name = String(space.map { "/:".contains($0) ? "-" : $0 }.drop(while: { $0 == "." }))
    while name.utf8.count > 150 { name.removeLast() }
    let stem = "\(name), \(day.replacingOccurrences(of: ":", with: "."))"
    let all = world.home.appendingPathComponent(words.aside)
    let taken = live.values.compactMap { $0.record.leaving?.aside.lastPathComponent }
    var free = stem
    var number = 2
    while taken.contains(free) || FileManager.default.fileExists(atPath: all.appendingPathComponent(free).path) {
      free = "\(stem) (\(number))"
      number += 1
    }
    return all.appendingPathComponent(free)
  }

  private func leaveIfSent(_ domain: String) async {
    // A folder that stands does not know what is not sent: the queue forgets it after a day, and the system names no
    // file that it has never offered.
    guard self.state(domain).connection == .good, let record = live[domain]?.record, record.connection == .good else {
      if live[domain]?.askAt == nil { live[domain]?.askAt = now.addingTimeInterval(Self.again) }
      return
    }
    // It offers them when the connection is back, and not in the same second.
    if (0..<Self.again).contains(now.timeIntervalSince1970 - record.since) { return }
    guard let core = self.core(domain), let unsent = try? await mac.unsent(domain), unsent.isEmpty else { return }
    let state = self.state(domain)
    guard live[domain]?.record.isWaiting == true, state.problems.isEmpty, state.questions.isEmpty,
      let waiting = try? core.outbox.waiting(now: now), let open = try? core.outbox.unfinished(),
      let wanted = try? core.outbox.wantedBack(), let stages = try? core.deletions.stages(now: now),
      waiting == 0, open.isEmpty, wanted.isEmpty, stages.isEmpty
    else { return }
    try? depart(domain, .turnedOff)
  }

  /// First what was not sent is put aside and compared, and only then does the system take the folder away. Cut off
  /// anywhere, it is all done again: what is saved already is found to be the same.
  private func leave(_ domain: String) async {
    guard var record = live[domain]?.record, let leaving = record.leaving else { return }
    // One that never came to the Finder does not leave it.
    let isTaken = leaving.why == .otherPerson && record.isAdded
    var isTold = false
    // The person may have taken it away in the settings of the Mac before, or this was cut off after the system let go
    // of it. What the system has kept then, nobody here has seen.
    var isSeen = false
    let names = FolderWords(of: leaving.aside)
    do {
      let core = self.core(domain)
      // Nobody will answer these any more, and nothing is deleted without an answer.
      try? core?.deletions.folderLeaves()
      // The space may have been brought back from a copy since it was last asked, and then the list here calls files
      // sent that it no longer has. Without a connection the list is all there is, and a server that shows somebody the
      // door does not say what it has erased since.
      var isListNew = false
      if state(domain).connection != .removed { isListNew = (try? await core?.refresh()) != nil }
      if isSetBack(record), leaving.hasOtherHistory != true {
        try edit(domain) { $0.leaving?.hasOtherHistory = true }
        record = live[domain]?.record ?? record
      }
      if let mine = try await mac.domains().first(where: { $0.id == domain }) {
        let aside = await self.aside(domain, record, core, isListNew)
        let isRead = mine.isEnabled ? try await putAside(domain, record, aside) : false
        // One that is not let in cannot be read. The system itself lays aside what it has not handed over, and all of
        // it when something of that may be nowhere but here: the space was brought back from a copy, or has erased what
        // lies in the trash.
        let isAll = isSetBack(record)
        let keepsAll = !isRead && (isAll || (try? aside.hasLastCopies()) ?? true)
        if let kept = try await mac.remove(domain, keepsAll: keepsAll), Self.isThere(kept) {
          let isByMac = keepsAll && !(isAll && mine.isEnabled)
          try? note(record, kept: kept, isByMac: isByMac)
          if FolderAside.count(in: leaving.aside) == 0 {
            let text = isByMac ? words.allKeptBySystem(isAll) : words.keptBySystem
            await say(record, isTaken ? words.otherPerson(text) : text, kept)
            isTold = true
          }
        }
        isSeen = true
      }
      // Asked while the board of the folder is still there.
      let isAll = isSetBack(record)
      let site = self.site(domain)
      // The note lies there also when it was macOS that had something to keep.
      let isSafe = isSeen && !isAll && !isTold && !FileManager.default.fileExists(atPath: leaving.aside.path)
      if leaving.why == .otherHistory {
        try startOver(domain)
      } else {
        if isTaken { try? remember(.init(team: record.team, person: record.person, why: leaving.why, isSafe: isSafe)) }
        await forget(domain)
      }
      let count = FolderAside.count(in: leaving.aside)
      if count > 0, leaving.isToShow {
        await mac.show(leaving.aside)
      } else if count > 0 {
        let thrown = FolderAside.count(in: leaving.aside.appendingPathComponent(names.thrown))
        let text = isAll ? words.laidAside(count) : words.notSent(count, thrown: thrown)
        await say(record, isTaken ? words.otherPerson(text) : text, leaving.aside)
      } else if isTaken, !isTold, let site {
        await mac.tell(
          .init(
            id: "\(domain).leaving", title: record.name, body: words.otherPerson(isSafe ? words.allSafe : nil),
            click: .address(Self.window(site))))
      }
      left.at = .distantPast
    } catch {
      live[domain]?.leaveAt = now.addingTimeInterval(Self.again)
      // Once, and not with every attempt.
      if Self.isRoom(error), record.told["aside"] == nil, let site = site(domain) {
        try? edit(domain) { $0.told["aside"] = 1 }
        live[domain]?.record.told["aside"] = 1
        await mac.tell(
          .init(id: "\(domain).leaving", title: record.name, body: words.noRoomAside, click: .address(Self.window(site))))
      }
    }
  }
  private func remember(_ one: FolderGone) throws {
    let all = gone.filter { !$0.isOf(one.team, one.person) } + [one]
    try cupboard.save(all)
    gone = all
  }
  /// macOS names a place even when it has had nothing to lay there. One it does not let Soty look at may hold files.
  private static func isThere(_ place: URL) -> Bool {
    do {
      return try place.checkResourceIsReachable()
    } catch CocoaError.fileReadNoSuchFile {
      return false
    } catch { return true }
  }
  private func say(_ record: FolderRecord, _ text: String, _ folder: URL) async {
    await mac.tell(
      .init(
        id: "\(record.domain).leaving", title: record.name, body: text, click: .folder(folder),
        button: .init(title: words.showButton, click: .folder(folder))))
  }

  private func aside(
    _ domain: String, _ record: FolderRecord, _ core: SpaceFolder?, _ isListNew: Bool
  ) async -> FolderAside {
    // The list and the queue are of the history before the copy: what they call sent may be nowhere but here.
    let core = isSetBack(record) ? nil : core
    var suspects: Set<String>?
    if let core, let system = try? await mac.unsent(domain), let outbox = try? core.outbox.touched(),
      let state = try? core.board.state()
    {
      suspects = Set(system.map(\.id) + outbox + state.problems.map(\.item))
    }
    return FolderAside(
      mirror: core?.mirror, outbox: core?.outbox, suspects: suspects, isHere: mac.isHere, isListNew: isListNew)
  }
  /// False: Soty may not look into the trash of the folder.
  private func putAside(_ domain: String, _ record: FolderRecord, _ aside: FolderAside) async throws -> Bool {
    guard let leaving = record.leaving, let ground = await mac.place(domain, nil) else {
      throw FolderAside.Unfinished(isRoom: false)
    }
    let folder = FolderWords(of: leaving.aside).thrown
    // It may take minutes, and the page is answered meanwhile.
    let (isAny, isRead) = try await Task.detached { () throws -> (Bool, Bool) in
      let thrown = try aside.findThrown(in: ground, as: folder)
      let found = try aside.find(in: ground) + (thrown ?? [])
      try FolderAside.save(found, into: leaving.aside)
      return (!found.isEmpty, thrown != nil)
    }.value
    if isAny {
      try cupboard.remember(.init(team: record.team, person: record.person, folder: leaving.aside))
      try note(record, kept: nil)
    }
    return isRead
  }
  private func note(_ record: FolderRecord, kept: URL?, isByMac: Bool = false) throws {
    guard let leaving = record.leaving else { return }
    try FileManager.default.createDirectory(at: leaving.aside, withIntermediateDirectories: true)
    let words = FolderWords(of: leaving.aside)
    let thrown = FolderAside.count(in: leaving.aside.appendingPathComponent(words.thrown))
    let text = words.noteText(
      leaving.why, space: record.name, kept: kept, isAll: isSetBack(record), isByMac: isByMac,
      isUnsent: FolderAside.count(in: leaving.aside) > thrown, isThrown: thrown > 0)
    try Data(text.utf8).write(to: leaving.aside.appendingPathComponent(words.noteName), options: .atomic)
  }

  /// The space was brought back from a copy, and this folder is of what it was before.
  private func isSetBack(_ record: FolderRecord) -> Bool {
    record.leaving?.why == .otherHistory || record.leaving?.hasOtherHistory == true
      || state(record.domain).isOfOtherHistory
  }

  /// The space is of another history now. The same pass, and a new folder.
  private func startOver(_ domain: String) throws {
    live[domain]?.core = nil
    try cupboard.erase(domain, but: ["pass.json", "pass.json.lock", "folder.json", "app.json"])
    try edit(domain) {
      ($0.leaving, $0.isAdded, $0.isEnabled, $0.isListed, $0.connection) = (nil, false, false, false, .good)
    }
    if let record = live[domain]?.record { live[domain] = Live(record: record) }
  }

  /// Nothing of the folder is on this computer any more, and the server may know it. Without a connection it learns
  /// it when the pass ends.
  private func forget(_ domain: String) async {
    if let base = cupboard.shelf(domain)?.settings()?.base, let passes = cupboard.passes(domain) {
      try? await SpaceFolderClient(base: base, passes: passes, hostHash: cupboard.hash, transport: transport).leave()
    }
    live[domain] = nil
    try? cupboard.erase(domain)
    await mac.withdraw(Self.unsent(domain))
  }

  // Room -----------------------------------------------------------------------------------------

  private func keepWhole(_ domain: String, _ core: SpaceFolder, _ isOn: Bool) async throws {
    guard let root = try core.mirror.root else { throw FolderReply.Refused.failed }
    if isOn {
      let here = Set(try await mac.onDisk(domain).map(\.id))
      let need = try core.kept(here: here, isWhole: true).need
      let free = freeRoom
      if need > free { return try edit(domain) { $0.refused = .init(need: need, free: free) } }
    }
    try edit(domain) { $0.refused = nil }
    try core.keep([root], isOn)
    live[domain]?.countedAt = .distantPast
    signal(domain)
  }
  private var freeRoom: Int64 { max(0, mac.freeRoom() - FolderRoom.reserve) }

  /// File by file: asked about a folder, the system stops at the first one that has to stay.
  private func freeUp(_ domain: String, _ core: SpaceFolder) async {
    guard await core.mayMakeRoom() else { return }
    for file in (try? await mac.onDisk(domain)) ?? [] {
      guard live[domain]?.record.leaving == nil else { return }
      _ = await letGo(domain, core, file.id)
    }
    live[domain]?.countedAt = .distantPast
  }
  /// Every file is looked at in its turn: it may take minutes, and Soty may erase one meanwhile. What nobody can say
  /// anything about stays.
  private func letGo(_ domain: String, _ core: SpaceFolder, _ file: String) async -> Bool {
    guard (try? core.mayLetGo(file)) == true else { return false }
    return await mac.evict(domain, file)
  }

  private func count(_ domain: String, _ core: SpaceFolder) async {
    guard var here = try? await mac.onDisk(domain), let record = live[domain]?.record, record.leaving == nil else {
      return
    }
    for (n, file) in here.enumerated() where file.size == 0 {
      here[n].size = (try? core.mirror.item(file.id))?.size ?? 0
    }
    var used = here.reduce(0) { $0 + $1.size }
    if let limit = record.limit, used > FolderRoom.bytes(limit), await core.mayMakeRoom() {
      var files: [FolderRoom.File] = []
      for file in here {
        var opened: Date?
        if let place = await mac.place(domain, file.id) { opened = mac.opened(place) }
        files.append(.init(id: file.id, size: file.size, isKept: (try? core.isKept(file.id)) ?? true, opened: opened))
      }
      used = await FolderRoom.release(files, limit: limit) { await self.letGo(domain, core, $0) }
    }
    guard let sum = try? core.kept(here: Set(here.map(\.id))), let isWhole = try? core.isWhole else { return }
    live[domain]?.storage = .init(used: used, kept: sum.kept, space: sum.space, whole: isWhole)
    live[domain]?.missing = sum.missing
    if !sum.missing.isEmpty { run("bring", domain) { await self.bring(domain, core) } }
  }

  /// Two at a time, and not in the same second as all the other computers of the space.
  private func bring(_ domain: String, _ core: SpaceFolder) async {
    try? await world.sleep(Self.waking * world.chance())
    let mac = self.mac
    let hasBrought = await withTaskGroup(of: Bool.self) { group -> Bool in
      for _ in 0..<2 {
        group.addTask {
          var hasBrought = false
          while let id = await self.nextToBring(domain, core) {
            if (try? await mac.fetch(domain, id)) != nil { hasBrought = true }
          }
          return hasBrought
        }
      }
      var hasBrought = false
      for await one in group where one { hasBrought = true }
      return hasBrought
    }
    if hasBrought { live[domain]?.countedAt = .distantPast }
  }
  private func nextToBring(_ domain: String, _ core: SpaceFolder) -> String? {
    while let one = live[domain], let id = one.missing.first {
      guard one.record.leaving == nil, one.state.connection == .good, !mac.isSparing() else { return nil }
      live[domain]?.missing.removeFirst()
      let size = (try? core.mirror.item(id))?.size ?? 0
      if (try? core.isKept(id)) == true, size <= freeRoom { return id }
    }
    return nil
  }

  // Signals --------------------------------------------------------------------------------------

  func wireOpened() { follow(line?.opened(now: now) ?? []) }
  func wireClosed() { follow(line?.closed(now: now, chance: world.chance()) ?? []) }
  func wireSaid(_ text: String) {
    let steps = line?.heard(text, now: now) { domain in try? self.core(domain)?.mirror.mount }
    follow(steps ?? [])
  }

  private func listen() {
    let names = live.filter { $0.value.record.leaving == nil }.compactMapValues { $0.channel?.name }
    follow(line?.want(names, now: now) ?? [])
    follow(line?.tick(now: now, chance: world.chance()) ?? [])
  }
  private func follow(_ steps: [FolderLine.Step]) {
    for step in steps {
      switch step {
      case .open:
        let base = live.keys.sorted().compactMap { cupboard.shelf($0)?.settings()?.base }.first
        if let base, let key = line?.key, let address = FolderLine.address(of: base, key: key) { wire?.open(address) }
      case .close: wire?.close()
      case .send(let text): wire?.send(text)
      case .ask(let domain): live[domain]?.askAt = now
      case .rights(let domain, let isLost):
        live[domain]?.channel = nil
        live[domain]?.askAt = now.addingTimeInterval(isLost ? 0 : 20 * world.chance())
      case .change(let domain, let signal):
        live[domain]?.heardAt = now
        // The answer to a change of this computer was here before it.
        if let mirror = core(domain)?.mirror, (try? mirror.epoch) == signal.epoch, let cursor = try? mirror.cursor,
          signal.seq <= cursor
        {
          continue
        }
        self.signal(domain)
      }
    }
  }

  /// Twice an hour one question about all the spaces: a signal may be lost, and a channel may be dead and silent.
  private func check() {
    guard let checkAt else { return self.checkAt = now.addingTimeInterval(Self.checking * world.chance()) }
    guard now >= checkAt else { return }
    self.checkAt = now.addingTimeInterval(Self.checking + 300 * world.chance())
    run("check", "") { await self.checkAll() }
  }
  private func checkAll() async {
    var asked: [(domain: String, base: URL, space: CheckedSpace)] = []
    for (domain, one) in live.sorted(by: { $0.key < $1.key }) where one.record.leaving == nil && one.record.isAdded {
      // A channel that has just brought something is alive.
      if line?.isLive(domain) == true, now.timeIntervalSince(one.heardAt) < Self.checking { continue }
      guard let mirror = core(domain)?.mirror, let base = cupboard.shelf(domain)?.settings()?.base,
        let token = try? cupboard.passes(domain)?.token(), let epoch = try? mirror.epoch,
        let seq = try? mirror.cursor, let channel = one.channel
      else {
        if one.state.connection != .signIn { live[domain]?.askAt = now }
        continue
      }
      asked.append((domain, base, CheckedSpace(token: token, epoch: epoch, seq: seq, channelHash: channel.hash)))
    }
    guard let base = asked.first?.base else { return }
    asked = Array(asked.filter { $0.base == base }.prefix(SpaceFolderClient.mostCheckedSpaces))
    let answer = try? await SpaceFolderClient.check(
      asked.map { $0.space }, base: base, hostHash: cupboard.hash, transport: transport)
    var behind: [(domain: String, seq: Int)] = []
    for one in answer ?? [] where asked.indices.contains(one.place) {
      let (domain, _, space) = asked[one.place]
      if one.error == nil { behind.append((domain, space.seq)) } else { live[domain]?.askAt = now }
    }
    if behind.isEmpty { return }
    try? await world.sleep(Self.late)
    for (domain, seq) in behind where (try? core(domain)?.mirror.cursor) == seq {
      live[domain]?.isMissed = true
      live[domain]?.askAt = now
    }
  }

  // Notices --------------------------------------------------------------------------------------

  static func window(_ site: URL) -> URL {
    var parts = URLComponents(url: site, resolvingAgainstBaseURL: false)
    parts?.queryItems = [.init(name: "spaceFolder", value: "1")]
    return parts?.url ?? site
  }

  /// One for each kind, in the place of the older one. The same rows stand in the window of the folder, for those who
  /// have forbidden notices.
  private func tell(_ domain: String, _ core: SpaceFolder, _ state: Board.State) async {
    guard let site = site(domain), let record = live[domain]?.record else { return }
    let click = MacNotice.Click.address(Self.window(site))
    for kind in Board.Kind.allCases {
      guard let event = try? core.board.event(kind), event.number > record.told[kind.rawValue] ?? 0 else {
        continue
      }
      guard (try? edit(domain, { $0.told[kind.rawValue] = event.number })) != nil else { continue }
      let text = words.event(event)
      var button: MacNotice.Button?
      if kind == .launched, let group = event.entries.last?.group, event.entries.allSatisfy({ $0.group == group }) {
        button = .init(title: words.bringBackButton, click: .bringBack(domain: domain, group: group))
      }
      await mac.tell(
        .init(id: "\(domain).\(kind.rawValue)", title: text.title, body: text.body, click: click, button: button))
    }
    // The answer is given in Soty only: a notice is pressed by mistake.
    let asked = state.questions.map { "\($0.group) \($0.files)" }
    if asked != record.asked, (try? edit(domain, { $0.asked = asked })) != nil,
      let new = state.questions.last(where: { !record.asked.contains("\($0.group) \($0.files)") })
    {
      let text = words.question(new, space: record.name)
      await mac.tell(.init(id: "\(domain).question", title: text.title, body: text.body, click: click))
    }
    if let one = state.left.first,
      (try? core.board.change({ $0.left.removeAll { $0.group == one.group } })) != nil
    {
      let text = words.left(one)
      await mac.tell(.init(id: "\(domain).left", title: text.title, body: text.body, click: click))
    }
  }

  private static func unsent(_ domain: String) -> String { "\(domain).unsent" }
  /// One notice for all the files that do not leave, and it goes when they have left.
  private func watch(_ domain: String, _ core: SpaceFolder) async {
    guard let one = live[domain], let pending = one.pending,
      let files = try? await core.unsent(pending: pending, in: one.places),
      let record = live[domain]?.record, record.leaving == nil
    else { return }
    live[domain]?.queued = files.filter { $0.code == nil }.count
    var told = record.unsent
    if told?.isOver(files) == true {
      guard (try? edit(domain, { $0.unsent = nil })) != nil else { return }
      told = nil
      await mac.withdraw(Self.unsent(domain))
    }
    let calm = calmUntil ?? now.addingTimeInterval(Self.calm)
    calmUntil = calm
    if now < calm { return }
    let items = FolderUnsent.toTell(
      files, record.connection, since: Date(timeIntervalSince1970: record.since), now: now)
    guard FolderUnsent.isNews(items, after: told, now: now), let site = site(domain),
      (try? edit(domain, { $0.unsent = .init(items: items, at: self.now.timeIntervalSince1970) })) != nil
    else { return }
    let click = MacNotice.Click.address(Self.window(site))
    await mac.tell(
      .init(
        id: Self.unsent(domain), title: record.name, body: words.unsent(items.count), click: click,
        button: .init(title: words.showButton, click: click)))
  }

  // The board ------------------------------------------------------------------------------------

  func board() -> FolderBoard {
    var board = FolderBoard(failed: failed)
    guard cupboard.isUsed else { return board }
    load()
    board.folders = live.sorted { $0.key < $1.key }.map { folder($0.value) }
    if now.timeIntervalSince(left.at) >= Self.looking {
      var found: [FolderBoard.Aside] = []
      for one in cupboard.left() {
        let count = FolderAside.count(in: one.folder)
          + (found.first { $0.team == one.team && $0.person == one.person }?.files ?? 0)
        found.removeAll { $0.team == one.team && $0.person == one.person }
        if count > 0 { found.append(.init(team: one.team, person: one.person, files: count)) }
      }
      left = (now, found)
    }
    board.aside = left.found
    board.gone = gone.map { .init(team: $0.team, person: $0.person, why: "other-person", safe: $0.isSafe) }
    return board
  }

  private func folder(_ one: Live) -> FolderBoard.Folder {
    let (record, state) = (one.record, one.state)
    let troubled = Set(state.problems.map(\.item))
    // What is deleted here is not on its way up, and what was put back lies in the space as it was. A deletion that
    // waits for the server is in `state.waiting`.
    var still = one.vanished
    still.formUnion(one.back.filter { now.timeIntervalSince($0.value) < Self.late }.keys)
    let others = (one.unsent + one.new).filter { !troubled.contains($0.id) && !still.contains($0.id) }
    // The system tells how far all of it is, and so it is known of one file only.
    // At its two ends it is that of the files before.
    let part = others.count == 1 && troubled.isEmpty ? mac.sent(record.domain) : nil
    let sent = part.flatMap { $0 > 0 && $0 < 1 ? $0 : nil }
    var files = state.problems.map { FolderBoard.File(id: $0.item, name: $0.name, fraction: nil, problem: $0.code) }
    for one in others {
      let fraction = (one.fraction ?? sent).map { min(1, max(0, $0)) }
      files.append(.init(id: one.id, name: one.name, fraction: fraction, problem: nil))
    }
    var storage = one.storage
    (storage.free, storage.limit, storage.refused) = (freeRoom, FolderRoom.name(record.limit), record.refused)
    func ms(_ seconds: Double) -> Int { Int(seconds * 1000) }
    // The queue forgets after a day what nobody asks about, and a folder that stands may stand for longer.
    let waiting = record.connection == .good ? state.waiting : max(state.waiting, one.queued)
    let connection: String
    switch record.connection {
    case .signIn: connection = "sign-in"
    case .updateSoty: connection = "update"
    case .offline, .hold: connection = record.connection.rawValue
    case .good, .removed, .otherHistory: connection = "good"
    }
    return .init(
      team: record.team, person: record.person, name: record.name, phase: record.phase,
      why: record.leaving?.why == .otherPerson ? "other-person" : nil, listed: one.listed?.files ?? 0,
      total: one.listed?.files, connection: connection,
      down: connection == "offline" && state.isDown == true, since: ms(record.since),
      unsent: troubled.count + max(others.count, waiting), problems: troubled.count,
      files: Array(files.prefix(FolderBoard.files)), storage: storage, power: !one.missing.isEmpty && mac.isSparing(),
      questions: state.questions.map {
        .init(group: $0.group, files: $0.files, until: $0.until.map(ms), folder: $0.folder, catalogs: $0.catalogs)
      },
      notices: Board.Kind.allCases.compactMap { kind in
        guard let event = try? one.core?.board.event(kind) else { return nil }
        return .init(kind: kind.rawValue, number: event.number, entries: event.entries.map(Self.entry))
      })
  }
  private static func entry(_ entry: Board.Entry) -> FolderBoard.Entry {
    var names: [String] = []
    if case .inUse(let some) = entry.reason { names = some }
    if case .launched(let some) = entry.reason { names = (some + (entry.tasks ?? [])).filter { !$0.isEmpty } }
    return .init(
      item: entry.item, name: entry.name, reason: entry.reason.code, names: names, newItem: entry.newItem,
      newName: entry.newName)
  }

  // ----------------------------------------------------------------------------------------------

  private func run(_ work: String, _ domain: String, _ body: @escaping () async -> Void) {
    let key = "\(work) \(domain)"
    guard jobs[key] == nil else { return }
    jobs[key] = Task {
      await body()
      self.jobs[key] = nil
    }
  }

  private func edit(_ domain: String, _ change: (inout FolderRecord) -> Void) throws {
    guard let one = live[domain] else { return }
    var record = one.record
    change(&record)
    if record == one.record { return }
    // What stands there and cannot be read is written over only for a folder that goes.
    if one.isUnread, record.leaving == nil { throw FolderReply.Refused.failed }
    try cupboard.save(record)
    live[domain]?.record = record
  }

  /// nil: its files cannot be read, for a newer Soty has written them.
  private func core(_ domain: String) -> SpaceFolder? {
    if let core = live[domain]?.core { return core }
    guard live[domain] != nil, let shelf = cupboard.shelf(domain), let passes = cupboard.passes(domain),
      let base = shelf.settings()?.base
    else { return nil }
    let client = SpaceFolderClient(base: base, passes: passes, hostHash: cupboard.hash, transport: transport)
    let mac = self.mac
    let ground = SpaceFolder.Ground()
    let new = try? SpaceFolder(
      folder: shelf.folder, client: client,
      world: .init(
        clock: world.clock, sleep: world.sleep,
        place: { await mac.place(domain, $0 == ground.id ? nil : $0) }))
    ground.folder = new
    live[domain]?.core = new
    return new
  }
  /// Of what cannot be read nobody may say that all is well.
  private func state(_ domain: String) -> Board.State {
    (try? core(domain)?.board.state()) ?? Board.State(connection: .updateSoty)
  }
  private func site(_ domain: String) -> URL? { cupboard.shelf(domain)?.settings()?.site }
}

extension Outbox {
  /// The files that something is still to be sent about.
  func touched() throws -> [String] {
    try unfinished().map(\.item) + behind()
      + database.rows("select item from intents where item is not null") { $0.text(0) }.compactMap { $0 }
  }
}
