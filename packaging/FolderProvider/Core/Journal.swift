import Foundation

/// Keeps the mirror on the last number of the space. The app and its extension may both do it at once: the mirror
/// takes a message only when it joins what is there, and never goes back.
final class Journal {
  /// The database of the server was restored from a copy, so its numbers are of another history, and this disk may
  /// hold what is nowhere else. Nothing has been changed here and nothing may be sent: the app puts the files aside,
  /// calls `Mirror.startOver` and builds the folder anew.
  struct OtherHistory: Error, Equatable {
    let epoch: String
  }
  /// The server and this program do not understand each other; asking on would never end.
  struct GoesInCircles: Error {}

  /// Where the signals come from now. Only the hash of the name may be logged.
  struct Channel: Equatable {
    let name: Secret
    let hash: String
  }

  private let client: SpaceFolderClient
  private let mirror: Mirror
  private let outbox: Outbox?
  static let mostLists = 5

  init(client: SpaceFolderClient, mirror: Mirror, outbox: Outbox? = nil) {
    (self.client, self.mirror, self.outbox) = (client, mirror, outbox)
  }

  /// Everything after the cursor, and the whole list first when there is none.
  @discardableResult
  func catchUp(missed: Bool = false) async throws -> Channel {
    var missed = missed
    for _ in 0..<Self.mostLists {
      guard let epoch = try mirror.epoch, var cursor = try mirror.cursor else {
        try await list()
        continue
      }
      do {
        while true {
          let page = try await client.changes(epoch: epoch, since: cursor, missed: missed)
          missed = false
          guard page.epoch == epoch else { throw OtherHistory(epoch: page.epoch) }
          _ = try write {
            try $0.apply(epoch: epoch, prev: page.prev, seq: page.seq, items: page.items, complete: page.complete)
          }
          try mirror.note(mayDelete: page.mayDelete)
          if !page.more { return Channel(name: page.channel, hash: page.channelHash) }
          guard page.seq > cursor else { throw GoesInCircles() }
          cursor = page.seq
        }
      } catch let refusal as Refusal where refusal.verdict.step == .rebuild {
        if let other = refusal.details.epoch, other != epoch { throw OtherHistory(epoch: other) }
        // Too far behind in the same history: the new list is the truth, and what is not in it was erased.
        try await list()
      }
    }
    throw GoesInCircles()
  }

  /// The pages are not one moment, so a list is always followed by the changes after the cursor of its first page.
  private func list() async throws {
    let known = try mirror.epoch
    for _ in 0..<Self.mostLists {
      do {
        let first = try await client.list()
        if let known, known != first.epoch { throw OtherHistory(epoch: first.epoch) }
        var rows = first.items
        var page = first
        while let after = page.after {
          page = try await client.list(after: after, cursor: first.cursor)
          guard page.epoch == first.epoch, page.mayDelete == first.mayDelete, page.person == first.person else { break }
          rows += page.items
        }
        // Left the pages in the middle: the rest of them is another list.
        guard page.after == nil, page.epoch == first.epoch, page.mayDelete == first.mayDelete,
          page.person == first.person
        else { continue }
        try outbox?.keepRoads(in: mirror)
        _ = try write { try $0.replace(with: rows, from: first) }
        return
      } catch let refusal as Refusal where refusal.verdict.step == .rebuild {
        continue
      }
    }
    throw GoesInCircles()
  }

  /// A signal of the channel. It is applied when it joins the cursor, and otherwise only says that it is time to ask.
  func hear(_ signal: SpaceSignal) async throws {
    let applied = try write {
      try $0.apply(epoch: signal.epoch, prev: signal.prev, seq: signal.seq, items: signal.items)
    }
    if !settles(applied) { try await catchUp() }
  }

  /// The answer to a change this computer has made. The system gets that change as the answer itself, so when it had
  /// everything before it, it has everything up to it.
  func absorb(_ change: SpaceChange) async throws {
    // Before the list: with a hole in it this ends here, and somebody may have moved it again when that is closed.
    for case .item(let item) in change.items where item.state == .active {
      if let folder = item.parentId { try outbox?.land(taken: item.id, in: folder) }
    }
    let told = try mirror.told
    let applied = try write {
      try $0.apply(
        epoch: change.epoch, prev: change.prev, seq: change.seq, items: change.items, complete: change.complete)
    }
    if settles(applied) {
      if applied == .applied, told >= change.prev { try mirror.tell(change.seq) }
    } else {
      try await catchUp()
    }
  }

  /// The trash of this Mac first: a row that has come back may be erased with these very changes, and then nothing
  /// would say that it had. Whoever is ended in between finds it so the next time. And once more after it: the system
  /// may ask about one file before it hears any news, and until then nobody would hold what Soty has erased in a folder
  /// that has just come back.
  private func write<Answer>(_ change: (Mirror) throws -> Answer) throws -> Answer {
    try outbox?.unbin(backIn: mirror)
    let answer = try change(mirror)
    try outbox?.unbin(backIn: mirror)
    return answer
  }
  private func settles(_ applied: Mirror.Applied) -> Bool { applied == .applied || applied == .known }
}
