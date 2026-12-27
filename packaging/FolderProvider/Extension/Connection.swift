import FileProvider
import Foundation
import os

/// One folder while this process lives: the core, what it needs of the system, and its clocks.
final class Connection {
  let folder: SpaceFolder
  let settings: Shelf.Settings
  let manager: NSFileProviderManager
  let phrases = Phrases(Voice.tables)
  static let voice = Voice()
  private let bell: Bell
  private let settling: Round
  private let tidying: Round
  private static let journal = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Soty", category: "system")
  private static let absences = Tally()

  /// What the app and the extension can both open. The name is that of the build, and no file here knows it.
  static var group: URL? {
    let settings = Bundle.main.object(forInfoDictionaryKey: "NSExtension") as? [String: Any]
    guard let name = settings?["NSExtensionFileProviderDocumentGroup"] as? String else { return nil }
    return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: name)
  }

  /// nil: nobody is signed in on this computer, or the app has not made the folder.
  init?(_ domain: NSFileProviderDomain) throws {
    guard let group = Self.group, let manager = NSFileProviderManager(for: domain) else {
      throw NSFileProviderError(.serverUnreachable)
    }
    let ground = SpaceFolder.Ground()
    let world = SpaceFolder.World(
      place: { id in
        do {
          return try await manager.getUserVisibleURL(for: ground.id == id ? .rootContainer : .init(id))
        } catch {
          // Numbers only: what the system says of a file that is not there, and what it says when it is busy.
          let known = error as NSError
          if let times = Self.absences.add("\(known.domain) \(known.code)") {
            Self.journal.info("no place: \(known.domain, privacy: .public) \(known.code, privacy: .public) × \(times)")
          }
          return nil
        }
      },
      holder: { place in
        await withCheckedContinuation { answer in
          NSFileProviderManager.getIdentifierForUserVisibleFile(at: place) { id, _, _ in
            answer.resume(returning: id == .rootContainer ? ground.id : id?.rawValue)
          }
        }
      })
    guard let shelf = Shelf(group: group, domain: domain.identifier.rawValue), let settings = shelf.settings(),
      let folder = try shelf.open(world, transport: WebTransport())
    else { return nil }
    ground.folder = folder
    (self.folder, self.settings, self.manager) = (folder, settings, manager)

    let bell = Bell(ring: {
      try? await manager.signalErrorResolved(NSFileProviderError(.cannotSynchronize))
      try? await manager.signalEnumerator(for: .workingSet)
    })
    self.bell = bell
    settling = Round(news: { await bell.call() }, walk: { try await folder.settle() })
    tidying = Round(
      news: {
        // There may be room in the space now.
        try? await manager.signalErrorResolved(NSFileProviderError(.insufficientQuota))
        await bell.call()
      }, walk: { try await folder.tidy() })
    // The process before this one may have been ended between two of them.
    settling.call(at: Date())
    tidying.call(at: Date())
  }

  func close() {
    settling.stop()
    tidying.stop()
  }
  /// The app has the system ask for changes when it has something for `settle`, an answer of the person above all.
  func isAsked() { settling.call(at: Date()) }

  // ----------------------------------------------------------------------------------------------

  /// The bell is not rung while a change waits for its answer, and the news do not come before it.
  func change(_ body: () async -> Void) async {
    bell.begins()
    await folder.answering {
      await body()
      bell.ends()
    }
  }

  func place(of id: NSFileProviderItemIdentifier) async throws -> String {
    guard id == .rootContainer else { return id.rawValue }
    if try folder.mirror.root == nil { _ = try await folder.refresh() }
    guard let root = try folder.mirror.root else { throw SpaceFolder.Trouble.unreachable }
    return root
  }

  func item(_ id: NSFileProviderItemIdentifier) async throws -> NSFileProviderItem {
    if id == .rootContainer || id == .trashContainer { return Container(id, name: settings.name) }
    guard let face = try await folder.face(of: id.rawValue, phrases) else { throw SpaceFolder.Ending.gone }
    return item(face)
  }
  func item(_ row: SpaceItem) throws -> NSFileProviderItem { item(try folder.face(row, phrases)) }
  func item(_ face: Face) -> NSFileProviderItem {
    Item(face, root: try? folder.mirror.root, isOther: Self.voice.isOther)
  }

  // Answers --------------------------------------------------------------------------------------

  struct Answer {
    var item: NSFileProviderItem?
    var fetch = false
    /// What the system is to hand over once more.
    var pending: NSFileProviderItemFields = []
    var error: Error?
  }

  /// To a creation, a change and a move to the trash.
  func answer(_ reply: SpaceFolder.Reply, to id: NSFileProviderItemIdentifier, isNew: Bool = false) throws -> Answer {
    let pending: NSFileProviderItemFields = try folder.owesContent(reply) ? .contents : []
    switch reply {
    case .item(let row, let fetch): return Answer(item: try item(row), fetch: fetch, pending: pending)
    // The item as it was, in the place where it was, brings it back from the trash.
    case .back(let row, _): return Answer(item: try item(row), pending: pending)
    case .removed: return Answer()
    // What the server has never had cannot be gone from it, and the system would throw the file away.
    case .noSuchItem where isNew: return Answer(error: NSFileProviderError(.serverUnreachable))
    case .noSuchItem: return Answer(error: Self.gone(id))
    case .excluded: return Answer(error: NSFileProviderError(.excludedFromSync))
    case .trouble(let trouble): return Answer(error: heard(trouble))
    }
  }

  /// To a deletion past the trash. nil: the system may forget the file.
  func answer(toDeletion reply: SpaceFolder.Reply) throws -> Error? {
    switch reply {
    case .back(let row, _): return NSError.fileProviderErrorForRejectedDeletion(of: try item(row))
    case .trouble(let trouble): return heard(trouble)
    case .item, .removed, .noSuchItem, .excluded: return nil
    }
  }

  /// To a question that did not come through the core's own answers.
  func error(_ error: Error, at id: NSFileProviderItemIdentifier) -> Error {
    if error is NSFileProviderError { return error }
    do {
      let name = try folder.mirror.item(id.rawValue)?.name ?? ""
      switch try folder.explain(error, at: id.rawValue, name) {
      case .noSuchItem: return Self.gone(id)
      case .trouble(let trouble): return heard(trouble)
      default: return NSFileProviderError(.serverUnreachable)
      }
    } catch is CancellationError {
      return CocoaError(.userCancelled)
    } catch {
      return NSFileProviderError(.serverUnreachable)
    }
  }

  private static func gone(_ id: NSFileProviderItemIdentifier) -> Error {
    NSError.fileProviderErrorForNonExistentItem(withIdentifier: id)
  }

  private func heard(_ trouble: SpaceFolder.Trouble) -> Error {
    switch trouble {
    case .unreachable, .rests: return NSFileProviderError(.serverUnreachable)
    case .signIn: return NSFileProviderError(.notAuthenticated)
    case .room: return NSFileProviderError(.insufficientQuota)
    case .refused: return NSFileProviderError(.cannotSynchronize)
    // Either the bell rings, or the system does not ask again for hours.
    case .waits, .unfinished:
      settling.call(at: Date().addingTimeInterval(Deletions.quiet))
      return NSFileProviderError(.cannotSynchronize)
    }
  }
}

/// Whether the folders speak another language than the tables of the extension.
final class Voice {
  /// The one in which macOS reads the tables.
  static let tables = InterfaceLanguage.ofSystem(Array(Bundle.main.preferredLocalizations.prefix(1)))

  private let lock = NSLock()
  private var speech: Speech?
  init() { listen() }

  /// Both answers to the system are of one moment, and the next is the one in which it asks for changes: the app has it
  /// ask when another language is chosen.
  func listen() {
    let new = Connection.group.flatMap(Speech.init(group:))
    lock.withLock { speech = new ?? speech }
  }
  var isOther: Bool { lock.withLock { speech?.isOther(than: Self.tables) ?? false } }
  /// The system compares it with the one it knows, and makes nothing of a number.
  var version: NSFileProviderDomainVersion {
    (0..<lock.withLock { speech?.number ?? 0 }).reduce(NSFileProviderDomainVersion()) { version, _ in version.next() }
  }
}

/// 3,000 deleted files are 3,000 equal answers. The 1st, 2nd, 4th, 8th… of them is worth a line.
private final class Tally {
  private let lock = NSLock()
  private var counts: [String: Int] = [:]
  func add(_ name: String) -> Int? {
    lock.withLock {
      let count = (counts[name] ?? 0) + 1
      counts[name] = count
      return count & (count - 1) == 0 ? count : nil
    }
  }
}
