import FileProvider
import Foundation

/// What lies in one place, and what is new there.
final class Listing: NSObject, NSFileProviderEnumerator {
  private let connection: Connection
  private let id: NSFileProviderItemIdentifier
  private let lock = NSLock()
  private var tasks: [Task<Void, Never>] = []
  init(_ connection: Connection, of id: NSFileProviderItemIdentifier) { (self.connection, self.id) = (connection, id) }

  func invalidate() { lock.withLock { tasks.forEach { $0.cancel() } } }
  private func run(_ body: @escaping () async -> Void) {
    lock.withLock { tasks.append(Task { await body() }) }
  }

  private var shelved: SpaceFolder.Shelved {
    switch id {
    case .rootContainer: return .folder(nil)
    case .trashContainer: return .trash
    case .workingSet: return .workingSet
    default: return .folder(id.rawValue)
    }
  }

  func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
    let isFirst = [NSFileProviderPage.initialPageSortedByName, NSFileProviderPage.initialPageSortedByDate]
      .contains { $0 as Data == page.rawValue }
    let last = isFirst ? "" : String(decoding: page.rawValue, as: UTF8.self)
    let (connection, id, shelved) = (self.connection, self.id, self.shelved)
    run {
      do {
        let (faces, next) = try await connection.folder.list(shelved, after: last, connection.phrases)
        observer.didEnumerate(faces.map { connection.item($0) })
        observer.finishEnumerating(upTo: next.map { NSFileProviderPage(Data($0.utf8)) })
      } catch {
        observer.finishEnumeratingWithError(connection.error(error, at: id))
      }
    }
  }

  func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
    let (connection, id) = (self.connection, self.id)
    connection.isAsked()
    Connection.voice.listen()
    let since = String(decoding: anchor.rawValue, as: UTF8.self)
    run {
      do {
        guard let news = try await connection.folder.changes(since: since, connection.phrases) else {
          return observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
        }
        if !news.changed.isEmpty { observer.didUpdate(news.changed.map { connection.item($0) }) }
        if !news.gone.isEmpty { observer.didDeleteItems(withIdentifiers: news.gone.map { .init($0) }) }
        observer.finishEnumeratingChanges(
          upTo: NSFileProviderSyncAnchor(Data(news.next.text.utf8)), moreComing: news.isMore)
        try connection.folder.heard(news.next)
      } catch {
        observer.finishEnumeratingWithError(connection.error(error, at: id))
      }
    }
  }

  func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
    let anchor = try? connection.folder.anchor()
    completionHandler(anchor.map { NSFileProviderSyncAnchor(Data($0.text.utf8)) })
  }
}
