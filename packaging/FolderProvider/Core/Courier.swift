import CryptoKit
import Foundation

/// A file that waits to be sent, and what it was when it was counted.
struct Cargo {
  let file: URL
  let content: FileContent

  /// The storage would refuse another part than the one that was counted, but only after all of its way there.
  func part(_ n: Int) throws -> Data {
    let range = try ContentId.range(content.size, part: n)
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    try handle.seek(toOffset: UInt64(range.lowerBound))
    let bytes = try range.isEmpty ? Data() : handle.read(upToCount: range.count) ?? Data()
    guard Hex.text(Insecure.MD5.hash(data: bytes)) == content.md5s[n - 1] else {
      throw ContentId.Failure.fileChanged
    }
    return bytes
  }
}

/// Takes one wish of the person to the server, and to an end the system can be told about.
///
/// Any answer can be lost and the process can be killed between any two lines, so nothing is remembered here. The
/// wish and its `op` are in the outbox, and what has come of a file the server says itself: every attempt begins
/// with the same `/uploads`.
final class Courier {
  enum End {
    /// The server has it. The intent is still in the outbox: it goes when everything else about the file is saved.
    case done(SpaceChange)
    /// It is over, and the step says what happens to the file.
    case closed(Verdict.Step, Refusal?)
    /// An error at the file. nil: nothing is repeated by itself.
    case told(code: String?, again: Date?)
    /// Not now. No error at the file.
    case later(Date)
    /// The same, and nobody has asked the server: its time has not come.
    case rests(Date)
    /// The whole queue stands, not this wish alone.
    case stopped(Refusal?)
  }

  /// An address is good for ten minutes, and a line can be slow.
  static let signedAtOnce = 9
  static let partsAtOnce = 3
  /// Attempts in a row within one call. The system gives a call only so much time without progress.
  static let patience = 5
  static let longestPause: TimeInterval = 60
  static let mostMoves = 3

  private let client: SpaceFolderClient
  private let outbox: Outbox
  private let mirror: Mirror
  private let journal: Journal
  private let patience: Int
  private let clock: () -> Date
  private let sleep: (TimeInterval) async throws -> Void

  init(
    client: SpaceFolderClient, outbox: Outbox, mirror: Mirror, patience: Int = Courier.patience,
    clock: @escaping () -> Date = Date.init,
    sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }
  ) {
    (self.client, self.outbox, self.mirror, self.patience) = (client, outbox, mirror, patience)
    (self.clock, self.sleep) = (clock, sleep)
    journal = Journal(client: client, mirror: mirror, outbox: outbox)
  }

  /// Throws when the call was cancelled, when the file has changed since it was counted, and for
  /// `Journal.OtherHistory`. A cancelled call lets nothing go: the system also cancels what it will ask for again,
  /// and the parts that have come wait for it.
  /// `room` lets go what holds room for nothing, and says whether there was any.
  func send(
    _ intent: Outbox.Intent, cargo: Cargo? = nil, room: (() async throws -> Bool)? = nil,
    progress: @escaping (Int64) -> Void = { _ in }
  ) async throws -> End {
    var intent = intent
    var room = room
    var tries = 0
    var moves = 0
    while true {
      try Task.checkCancellation()
      guard intent.nextAt <= clock() else {
        guard intent.isTold else { return .rests(intent.nextAt) }
        return .told(code: nil, again: intent.nextAt == .distantFuture ? nil : intent.nextAt)
      }
      do {
        guard let fresh = try await remembered(intent) else { return .closed(.takeItem, nil) }
        intent = fresh
        do {
          let change = try await attempt(intent, cargo, progress) {
            if tries > 0 || intent.refusals > 0 { try self.outbox.goesOn(intent.key) }
            tries = 0
          }
          try outbox.forget(uploadOf: intent.op)
          return .done(change)
        } catch let refusal as Refusal
          where refusal.verdict.step == .findParent && moves < Self.mostMoves && intent.asksFor("parent") != nil
          && intent.route != .update
        {
          moves += 1
          intent = try outbox.redirect(intent.key, to: await living(intent.asksFor("parent")!), now: clock())
          continue
        }
      } catch {
        if Task.isCancelled { throw CancellationError() }
        if error is Journal.OtherHistory || error is ContentId.Failure { throw error }
        let refusal = error as? Refusal
        if refusal?.code == "QUOTA", let make = room {
          room = nil
          if (try? await make()) == true { continue }
          try Task.checkCancellation()
        }
        switch try outbox.failed(intent.key, error, now: clock()) {
        case .again(let date):
          tries += 1
          let pause = date.timeIntervalSince(clock())
          guard tries <= patience, pause <= Self.longestPause else { return .later(date) }
          try await sleep(max(0, pause))
          guard let same = try outbox.intent(intent.key) else { return .closed(.takeItem, nil) }
          intent = same
        case .anew(let new):
          try outbox.forget(uploadOf: intent.op)
          intent = new
        case .tell(let again): return .told(code: refusal?.code, again: again)
        case .closed: return .closed(refusal?.verdict.step ?? .tellPerson, refusal)
        case .stop: return .stopped(refusal)
        }
      }
    }
  }

  /// The server keeps room for an upload for a day. One whose wish is no more is let go, and asked about again
  /// until the server has heard it. `some`: that of a file that is gone, instead. Its wish stays, in case the server has
  /// the file already and its answer was lost, and asks for another upload if the file comes back.
  /// True: there is more room than before, though the server may not have heard of all of them.
  @discardableResult
  func letGo(_ some: [String]? = nil) async throws -> Bool {
    var isMore = false
    for upload in try some ?? outbox.abandoned() {
      do {
        try await client.abort(upload)
      } catch let refusal as Refusal where [.sendAnew, .askUploadAgain].contains(refusal.verdict.step) {
        // It is over already, or the file has come after all.
      } catch {
        if isMore { return true }
        throw error
      }
      try outbox.forget(upload: upload)
      isMore = true
    }
    return isMore
  }

  // ----------------------------------------------------------------------------------------------

  private func remembered(_ intent: Outbox.Intent) async throws -> Outbox.Intent? {
    guard clock().timeIntervalSince(intent.madeAt) >= Outbox.memory else { return intent }
    try await journal.catchUp()
    return try outbox.revived(intent, mirror: mirror, now: clock())
  }

  /// The server says that this folder is gone, so it is never the answer, whatever the mirror believes.
  private func living(_ folder: String) async throws -> String {
    try await journal.catchUp()
    let nearest = try mirror.nearestLive(folder) { try outbox.heir(of: $0, mirror) }
    guard let nearest, nearest != folder else { return try mirror.root ?? folder }
    return nearest
  }

  private func attempt(
    _ intent: Outbox.Intent, _ cargo: Cargo?, _ progress: @escaping (Int64) -> Void, arrived: () throws -> Void
  ) async throws -> SpaceChange {
    guard intent.route == .upload else { return try await client.change(intent) }
    let plan: UploadPlan
    switch try await client.upload(intent) {
    case .done(let change): return change
    case .plan(let answer): plan = answer
    }
    guard let cargo else {
      // Only the space could have had this content, and it waits for the parts of it. `letGo` tells it that none come.
      try outbox.opened(plan.id, by: intent.op)
      throw Refusal(status: 404, code: "GONE")
    }
    let content = cargo.content
    // Parts of another size would make another content of the same bytes.
    guard plan.partCount == content.md5s.count, Int64(plan.partSize) == (try ContentId.partSize(content.size)) else {
      throw Refusal(status: 500, code: nil)
    }
    try outbox.opened(plan.id, by: intent.op)
    try await carry(cargo, plan, progress, arrived: arrived)
    do {
      return try await client.complete(plan.id)
    } catch let refusal as Refusal where refusal.verdict.step == .findParent {
      // The bytes are all there and need not go again.
      return try await client.complete(plan.id, parent: living(intent.asksFor("parent") ?? ""))
    }
  }

  private func carry(
    _ cargo: Cargo, _ plan: UploadPlan, _ progress: @escaping (Int64) -> Void, arrived: () throws -> Void
  ) async throws {
    let content = cargo.content
    func size(_ n: Int) throws -> Int64 { Int64(try ContentId.range(content.size, part: n).count) }
    let have = Set(plan.have)
    var missing = (1...plan.partCount).filter { !have.contains($0) }
    var there = content.size - (try missing.reduce(0) { try $0 + size($1) })
    progress(there)
    while !missing.isEmpty {
      let batch = Array(missing.prefix(Self.signedAtOnce))
      missing.removeFirst(batch.count)
      let signed = try await client.sign(batch.map { (n: $0, md5: content.md5s[$0 - 1]) }, of: plan.id).parts
      guard signed.allSatisfy({ batch.contains($0.n) }) else { throw Refusal(status: 500, code: nil) }
      // Those without an address have come meanwhile.
      for n in batch where !signed.contains(where: { $0.n == n }) { there += try size(n) }
      let client = self.client
      let failure = try await withThrowingTaskGroup(of: Result<Int, Error>.self) { group -> Error? in
        var rest = signed[...]
        var failure: Error?
        for part in rest.prefix(Self.partsAtOnce) {
          group.addTask { await Self.put(part, of: cargo, by: client) }
        }
        rest = rest.dropFirst(Self.partsAtOnce)
        while let result = try await group.next() {
          switch result {
          case .success(let n):
            there += try size(n)
            progress(there)
            try arrived()
          // What is on its way already may still come: sixteen megabytes each.
          case .failure(let error): failure = failure ?? error
          }
          if failure == nil, let part = rest.popFirst() {
            group.addTask { await Self.put(part, of: cargo, by: client) }
          }
        }
        return failure
      }
      if let failure { throw failure }
    }
  }
  private static func put(
    _ part: SignedParts.Part, of cargo: Cargo, by client: SpaceFolderClient
  ) async -> Result<Int, Error> {
    do {
      try await client.put(cargo.part(part.n), md5: cargo.content.md5s[part.n - 1], to: part.url)
      return .success(part.n)
    } catch {
      return .failure(error)
    }
  }
}

extension Outbox.Intent {
  /// One field of the request.
  func asksFor(_ field: String) -> String? {
    (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?[field] as? String
  }
}

// Uploads the server has opened for an intent.
extension Outbox {
  func opened(_ upload: String, by op: String) throws {
    try database.run(
      "insert into uploads values(?, ?) on conflict(op) do update set id = excluded.id", op, upload)
  }
  /// Nobody will finish these: their intent was closed, or has become another one.
  func abandoned() throws -> [String] {
    try database.rows("select id from uploads where op not in (select op from intents) order by id") { $0.text(0) }
      .compactMap { $0 }
  }
  /// The uploads the server keeps, by the key of the intent.
  func opened() throws -> [String: String] {
    let all = try database.rows("select key, id from intents join uploads on uploads.op = intents.op") { row in
      row.text(0).flatMap { key in row.text(1).map { (key, $0) } }
    }
    return Dictionary(uniqueKeysWithValues: all.compactMap { $0 })
  }
  func forget(uploadOf op: String) throws { try database.run("delete from uploads where op = ?", op) }
  func forget(upload: String) throws { try database.run("delete from uploads where id = ?", upload) }
}

/// So many at a time, in the order they came.
actor Gate {
  private var free: Int
  private var waiting: [(id: UUID, turn: CheckedContinuation<Void, Error>)] = []
  private var gone: Set<UUID> = []

  init(_ width: Int) { free = width }

  nonisolated func pass<T>(_ body: () async throws -> T) async throws -> T {
    try await enter()
    do {
      let result = try await body()
      await leave()
      return result
    } catch {
      await leave()
      throw error
    }
  }

  private func enter() async throws {
    try Task.checkCancellation()
    if free > 0 { return free -= 1 }
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (turn: CheckedContinuation<Void, Error>) in
        if gone.remove(id) != nil { return turn.resume(throwing: CancellationError()) }
        waiting.append((id, turn))
      }
    } onCancel: {
      Task { await self.giveUp(id) }
    }
  }
  private func leave() {
    if waiting.isEmpty { free += 1 } else { waiting.removeFirst().turn.resume() }
  }
  private func giveUp(_ id: UUID) {
    if let place = waiting.firstIndex(where: { $0.id == id }) {
      waiting.remove(at: place).turn.resume(throwing: CancellationError())
    } else {
      gone.insert(id)
    }
  }
}
