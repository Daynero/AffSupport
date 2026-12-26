import AppKit
import FileProvider
import Security

/// The folders as the launcher sees them. There is none in a Soty that was built or signed without the extension, and
/// then the agent does not offer them either.
final class FolderService {
  static let pause: TimeInterval = 2

  private let keeper: FolderKeeper
  private let cupboard: FolderCupboard
  private let mailbox: FolderMailbox
  private let system = FolderSystem()
  private let socket = FolderSocket()
  private let mail: URL
  private var source: DispatchSourceFileSystemObject?
  private var work: [Task<Void, Never>] = []

  /// `support`: where the agent of this Soty keeps its files.
  init?(support: URL, language: InterfaceLanguage) {
    let info = Bundle.main.infoDictionary ?? [:]
    guard let group = info["SotyFolderGroup"] as? String, Self.isOurs(group),
      let plugins = Bundle.main.builtInPlugInsURL,
      FileManager.default.fileExists(atPath: plugins.appendingPathComponent("SotyFolderProvider.appex").path),
      let place = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let mailbox = try? FolderMailbox(folder: support.appendingPathComponent("space-folder"))
    else { return nil }
    if let trial = info["SotyFolderGigabyte"] as? Int, trial > 0 { FolderRoom.gigabyte = Int64(trial) }
    self.mailbox = mailbox
    mail = support.appendingPathComponent("space-folder/asks")
    cupboard = FolderCupboard(group: place)
    keeper = FolderKeeper(
      cupboard: cupboard, mac: system, transport: WebTransport(),
      world: .init(language: language), key: info["SotyFolderKey"] as? String, wire: socket)
  }

  /// Without the right to the group, or signed by another team than the one it is named after, the system would ask the
  /// person whether Soty may look into the files of another program.
  private static func isOurs(_ group: String) -> Bool {
    guard let task = SecTaskCreateFromSelf(nil) else { return false }
    let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil)
    guard (groups as? [String])?.contains(group) == true, let team else { return false }
    return group.hasPrefix("\(team).")
  }
  /// Who has signed this Soty. An ad-hoc signature names nobody.
  private static var team: String? {
    var me: SecCode?
    var onDisk: SecStaticCode?
    var facts: CFDictionary?
    guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
      SecCodeCopyStaticCode(me, [], &onDisk) == errSecSuccess, let onDisk,
      SecCodeCopySigningInformation(onDisk, SecCSFlags(rawValue: kSecCSSigningInformation), &facts) == errSecSuccess
    else { return nil }
    return (facts as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
  }

  /// Another language was chosen in Soty.
  func speak(_ language: InterfaceLanguage) { Task { [keeper] in await keeper.speak(language) } }

  /// Files that were opened in the Finder. The system may have to fetch them first.
  func openFiles(_ files: [URL]) {
    for file in files where "." + file.pathExtension == CatalogFile.ending {
      Task.detached { [keeper] in
        guard let reader = try? FileHandle(forReadingFrom: file), let content = try? reader.read(upToCount: 2_048)
        else { return }
        await keeper.openCatalog(content)
      }
    }
  }

  /// Once, by the Soty that holds the lock.
  func start() {
    guard work.isEmpty else { return }
    let (keeper, mailbox, socket) = (self.keeper, self.mailbox, self.socket)
    system.pressed = { click in Task { await keeper.pressed(click) } }
    if cupboard.isUsed { system.expectClicks() }

    var knock: AsyncStream<Void>.Continuation!
    let knocks = AsyncStream<Void>(bufferingPolicy: .bufferingNewest(1)) { knock = $0 }
    let bell = knock!
    work.append(
      Task {
        for await _ in knocks {
          let asks = mailbox.take(now: Date())
          for ask in asks { try? mailbox.answer(await keeper.obey(ask), to: ask) }
          if !asks.isEmpty { try? mailbox.publish(await keeper.board()) }
        }
      })
    work.append(
      Task {
        while !Task.isCancelled {
          await keeper.tick()
          try? mailbox.publish(await keeper.board())
          // The watcher of the folder may have missed something.
          bell.yield()
          try? await Task.sleep(nanoseconds: UInt64(Self.pause * 1e9))
        }
      })
    work.append(
      Task {
        for await (number, event) in socket.events where socket.isLast(number) {
          switch event {
          case .opened: await keeper.wireOpened()
          case .said(let text): await keeper.wireSaid(text)
          case .closed: await keeper.wireClosed()
          }
        }
      })

    let folder = open(mail.path, O_EVTONLY)
    if folder >= 0 {
      let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: folder, eventMask: .write)
      source.setEventHandler { bell.yield() }
      source.setCancelHandler { close(folder) }
      source.resume()
      self.source = source
    }
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didWakeNotification, object: nil, queue: nil
    ) { _ in Task { await keeper.awoke() } }
  }
}
