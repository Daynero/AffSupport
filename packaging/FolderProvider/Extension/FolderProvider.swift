import FileProvider
import Foundation
import UniformTypeIdentifiers

/// The system asks here. Every question is answered exactly once, also when nobody waits for the answer any more, and
/// what the answer is, the core says.
@objc(FolderProvider)
final class FolderProvider: NSObject, NSFileProviderReplicatedExtension, NSFileProviderCustomAction,
  NSFileProviderDomainState
{
  /// Spotlight, and the antivirus programs whose names are known. The system compares the whole name of the program.
  private static let readers = [
    "mds", "mds_stores", "mdworker", "mdworker_shared", "mdbulkimport", "XProtect", "XprotectService", "wdavdaemon",
    "wdavdaemon_enterprise", "RTProtectionDaemon", "SophosScanD", "BDLDaemon", "esets_daemon", "clamscan", "clamd",
  ]

  private let domain: NSFileProviderDomain
  private let lock = NSLock()
  private var opened: Connection?
  private var isOver = false

  required init(domain: NSFileProviderDomain) {
    self.domain = domain
    super.init()
    // Who reads every file must not bring the whole space to this disk.
    UserDefaults.standard.set(Self.readers, forKey: "NSFileProviderExtensionNonMaterializingProcessNames")
    // What waits on the disk does not wait until somebody opens the folder.
    _ = try? connection()
  }

  func invalidate() {
    lock.withLock {
      isOver = true
      opened?.close()
      opened = nil
    }
  }

  /// What the conditions of Info.plist read of the folder as a whole.
  var userInfo: [AnyHashable: Any] { ["isOther": Connection.voice.isOther] }
  var domainVersion: NSFileProviderDomainVersion { Connection.voice.version }

  /// Looked for again each time there is none: the person may have signed in meanwhile.
  private func connection() throws -> Connection {
    try lock.withLock {
      if let opened { return opened }
      if isOver { throw NSFileProviderError(.serverUnreachable) }
      let new: Connection?
      // A disk that is full or a list that cannot be read says nothing about the files.
      do { new = try Connection(domain) } catch { throw NSFileProviderError(.serverUnreachable) }
      guard let new else { throw NSFileProviderError(.notAuthenticated) }
      opened = new
      return new
    }
  }

  private func run(_ body: @escaping (Progress) async -> Void) -> Progress {
    let progress = Progress(totalUnitCount: 1)
    let task = Task {
      await body(progress)
      progress.completedUnitCount = progress.totalUnitCount
    }
    progress.cancellationHandler = { task.cancel() }
    return progress
  }
  /// One change of the person. `isNew`: the server has not seen it yet.
  private func change(
    of id: NSFileProviderItemIdentifier, isNew: Bool = false, contents: URL? = nil,
    _ done: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void,
    _ body: @escaping (Connection, @escaping (Int64) -> Void) async throws -> SpaceFolder.Reply
  ) -> Progress {
    run { progress in
      let connection: Connection
      do { connection = try self.connection() } catch { return done(nil, [], false, error) }
      let size = contents.flatMap(Stillness.Look.init)?.size ?? 0
      if size > 0 { progress.totalUnitCount = size }
      await connection.change {
        do {
          let reply = try await body(connection) { progress.completedUnitCount = min($0, size) }
          let answer = try connection.answer(reply, to: id, isNew: isNew)
          done(answer.item, answer.pending, answer.fetch, answer.error)
        } catch {
          done(nil, [], false, connection.error(error, at: id))
        }
      }
    }
  }

  // Read -----------------------------------------------------------------------------------------

  func item(
    for identifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest,
    completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void
  ) -> Progress {
    run { _ in
      do {
        let connection = try self.connection()
        do { completionHandler(try await connection.item(identifier), nil) } catch {
          completionHandler(nil, connection.error(error, at: identifier))
        }
      } catch { completionHandler(nil, error) }
    }
  }

  func enumerator(
    for containerItemIdentifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest
  ) throws -> NSFileProviderEnumerator {
    Listing(try connection(), of: containerItemIdentifier)
  }

  func fetchContents(
    for itemIdentifier: NSFileProviderItemIdentifier, version requestedVersion: NSFileProviderItemVersion?,
    request: NSFileProviderRequest, completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void
  ) -> Progress {
    run { progress in
      let connection: Connection
      do { connection = try self.connection() } catch { return completionHandler(nil, nil, error) }
      do {
        let size = try connection.folder.mirror.item(itemIdentifier.rawValue)?.size ?? 0
        if size > 0 { progress.totalUnitCount = size }
        let (file, row) = try await connection.folder.content(
          of: itemIdentifier.rawValue, into: try connection.manager.temporaryDirectoryURL(), loader: WebLoader(),
          site: connection.settings.site, progress: { progress.completedUnitCount = min($0, size) })
        completionHandler(file, try connection.item(row), nil)
      } catch {
        completionHandler(nil, nil, connection.error(error, at: itemIdentifier))
      }
    }
  }

  // Changed --------------------------------------------------------------------------------------

  func createItem(
    basedOn itemTemplate: NSFileProviderItem, fields: NSFileProviderItemFields, contents url: URL?,
    options: NSFileProviderCreateItemOptions = [], request: NSFileProviderRequest,
    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void
  ) -> Progress {
    let id = itemTemplate.itemIdentifier
    return change(of: id, isNew: true, contents: url, completionHandler) { connection, progress in
      // The trash of Soty takes only what lay in the space.
      if itemTemplate.parentItemIdentifier == .trashContainer { return .excluded }
      let type = itemTemplate.contentType
      let kind: SpaceFolder.Newcomer.Kind =
        type?.conforms(to: .symbolicLink) == true ? .link : type?.conforms(to: .directory) == true ? .folder : .file
      return try await connection.folder.create(
        .init(
          template: id.rawValue, parent: try await connection.place(of: itemTemplate.parentItemIdentifier),
          name: itemTemplate.filename, kind: kind, file: url, savedAt: Self.savedAt(itemTemplate),
          mayExist: options.contains(.mayAlreadyExist)), progress: progress)
    }
  }

  func modifyItem(
    _ item: NSFileProviderItem, baseVersion version: NSFileProviderItemVersion,
    changedFields: NSFileProviderItemFields, contents newContents: URL?,
    options: NSFileProviderModifyItemOptions = [], request: NSFileProviderRequest,
    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void
  ) -> Progress {
    let id = item.itemIdentifier
    if id == .rootContainer || id == .trashContainer {
      // The system gives the folder itself a colour or a time. It is not a row of the space, and «gone» as an answer
      // would take the whole folder away.
      return self.item(for: id, request: request) { completionHandler($0, [], false, $1) }
    }
    let isMoved = changedFields.contains(.parentItemIdentifier)
    let isInTrash = item.parentItemIdentifier == .trashContainer
    return change(of: id, contents: newContents, completionHandler) { connection, progress in
      let parent = isInTrash ? "" : try await connection.place(of: item.parentItemIdentifier)
      // Only a catalogue has an ending that Soty does not know.
      let isCatalog = try connection.folder.mirror.item(id.rawValue)?.kind == .catalog
      var edit = SpaceFolder.Edit(
        id: id.rawValue, base: String(decoding: version.contentVersion, as: UTF8.self), savedAt: Self.savedAt(item),
        home: (parent: parent, name: isCatalog ? CatalogFile.inSoty(item.filename) : item.filename),
        isFromTrash: Face.isFromTrash(String(decoding: version.metadataVersion, as: UTF8.self)),
        isFolder: item.contentType?.conforms(to: .directory) == true)
      // The rest, such as tags and the last opening, stays on this computer.
      if changedFields.contains(.contents) { edit.file = newContents }
      if isInTrash && isMoved { return try await connection.folder.bin(edit, progress: progress) }
      if !isInTrash {
        if changedFields.contains(.filename) { edit.name = item.filename }
        if isMoved { edit.parent = parent }
      }
      let reply = try await connection.folder.modify(edit, progress: progress)
      if isMoved, case .item = reply, edit.isFromTrash {
        // What came back with its folder may never have been sent.
        try? await connection.manager.signalErrorResolved(NSFileProviderError(.excludedFromSync))
      }
      return reply
    }
  }

  func deleteItem(
    identifier: NSFileProviderItemIdentifier, baseVersion version: NSFileProviderItemVersion,
    options: NSFileProviderDeleteItemOptions = [], request: NSFileProviderRequest,
    completionHandler: @escaping (Error?) -> Void
  ) -> Progress {
    run { _ in
      let connection: Connection
      do { connection = try self.connection() } catch { return completionHandler(error) }
      await connection.change {
        do {
          let reply = try await connection.folder.remove(
            identifier.rawValue, named: try connection.folder.mirror.item(identifier.rawValue)?.name ?? "", .erase,
            base: String(decoding: version.contentVersion, as: UTF8.self),
            fromTrash: Face.isFromTrash(String(decoding: version.metadataVersion, as: UTF8.self)))
          completionHandler(try connection.answer(toDeletion: reply))
        } catch {
          completionHandler(connection.error(error, at: identifier))
        }
      }
    }
  }

  private static func savedAt(_ item: NSFileProviderItem) -> Date { (item.contentModificationDate ?? nil) ?? Date() }

  // The menu -------------------------------------------------------------------------------------

  /// The endings of the names in Info.plist: the id of the build stands before them.
  private enum Action: String {
    case keep, release, open
  }

  func performAction(
    identifier actionIdentifier: NSFileProviderExtensionActionIdentifier,
    onItemsWithIdentifiers itemIdentifiers: [NSFileProviderItemIdentifier],
    completionHandler: @escaping (Error?) -> Void
  ) -> Progress {
    let name = actionIdentifier.rawValue.split(separator: ".").last.map(String.init) ?? ""
    let ids = itemIdentifiers.map(\.rawValue)
    return run { _ in
      do {
        let connection = try self.connection()
        switch Action(rawValue: name) {
        case .keep?:
          try connection.folder.keep(ids, true)
          try? await connection.manager.signalEnumerator(for: .workingSet)
        case .release?:
          try connection.folder.keep(ids, false)
          try? await connection.manager.signalEnumerator(for: .workingSet)
          try await self.release(ids, connection)
        case .open?:
          if let id = ids.first, let row = try connection.folder.mirror.item(id) {
            try connection.folder.board.open(row.address(connection.settings.site), now: Date())
          }
        case nil: break
        }
        completionHandler(nil)
      } catch is CancellationError {
        completionHandler(CocoaError(.userCancelled))
      } catch {
        completionHandler(error)
      }
    }
  }

  /// The system lets a file go only after it has heard that it is not to be kept. What is open or not yet sent stays
  /// for the app, which looks again later.
  private func release(_ ids: [String], _ connection: Connection) async throws {
    var left = try await connection.folder.toLetGo(in: ids)
    for pause: UInt64 in [0, 1, 3, 10] where !left.isEmpty {
      try await Task.sleep(nanoseconds: pause * 1_000_000_000)
      var still: [String] = []
      // Meanwhile Soty may have erased one, or the person has chosen to keep it after all.
      for id in left where (try? connection.folder.mayLetGo(id)) == true {
        do { try await connection.manager.evictItem(identifier: .init(id)) } catch { still.append(id) }
      }
      left = still
    }
  }
}
