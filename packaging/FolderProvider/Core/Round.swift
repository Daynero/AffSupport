import Foundation

/// Comes back to what waits. Many calls ask for a round within a second, and each round says when the next one is due:
/// the earliest of these times holds.
final class Round {
  /// Something is always due when a time is read wrongly, and it must not take the whole processor.
  static let pause: TimeInterval = 0.5
  static let patience: TimeInterval = 60

  private let lock = NSLock()
  private var due: Date?
  private var nap: Task<Void, Never>?
  private var number = 0
  private var isOver = false
  private let clock: () -> Date
  private let sleep: (TimeInterval) async throws -> Void
  private let walk: () async throws -> SpaceFolder.Settled
  private let news: () async -> Void

  init(
    clock: @escaping () -> Date = Date.init,
    sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) },
    news: @escaping () async -> Void, walk: @escaping () async throws -> SpaceFolder.Settled
  ) { (self.clock, self.sleep, self.news, self.walk) = (clock, sleep, news, walk) }

  func call(at date: Date) {
    lock.withLock {
      if isOver { return }
      if let due, due <= date { return }
      nap?.cancel()
      number += 1
      let mine = number
      due = date
      nap = Task { await self.go(mine, at: date) }
    }
  }

  /// The system has let the extension go and may have made another one for the same folder in this process.
  func stop() {
    lock.withLock {
      isOver = true
      number += 1
      nap?.cancel()
    }
  }

  private func go(_ mine: Int, at date: Date) async {
    let wait = date.timeIntervalSince(clock())
    if wait > 0 { try? await sleep(wait) }
    let isMine = lock.withLock { () -> Bool in
      guard mine == number else { return false }
      nap = nil
      // Who calls from here on may have come too late for this round, and gets the next one.
      due = nil
      return true
    }
    guard isMine else { return }
    do {
      let settled = try await walk()
      if let again = settled.again { call(at: max(again, clock().addingTimeInterval(Self.pause))) }
      if settled.isNews { await news() }
    } catch {
      call(at: clock().addingTimeInterval(Self.patience))
    }
  }
}
