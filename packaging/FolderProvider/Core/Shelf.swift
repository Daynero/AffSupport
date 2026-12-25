import Foundation

/// Where the app and its extension keep all that belongs to one folder. The app makes it before the folder is shown
/// to the system, and takes it away after.
struct Shelf {
  struct Settings: Codable, Equatable {
    static let version = 1
    var version = Settings.version
    /// The server of the folders.
    let base: URL
    /// The space in Soty, `https://…/team/<space>`.
    let site: URL
    /// The name of the space, as the root of the folder has it.
    let name: String
  }

  let folder: URL

  /// `group` is what both of them can open. `domain` is the id of the folder for the system, and comes back from it.
  init?(group: URL, domain: String) {
    let isPlain = !domain.isEmpty && domain.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
    guard isPlain else { return nil }
    folder = group.appendingPathComponent("Folders").appendingPathComponent(domain)
  }

  private var file: URL { folder.appendingPathComponent("folder.json") }
  var passes: PassStore { PassStore(file: folder.appendingPathComponent("pass.json")) }

  /// nil: there is no such folder, or a newer Soty has made it.
  func settings() -> Settings? {
    guard let bytes = try? Data(contentsOf: file) else { return nil }
    let settings = try? JSONDecoder().decode(Settings.self, from: bytes)
    return settings?.version == Settings.version ? settings : nil
  }
  func save(_ settings: Settings) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try Durable.replace(file, with: JSONEncoder().encode(settings))
  }

  /// nil: nobody is signed in on this computer.
  func open(_ world: SpaceFolder.World, transport: Transport) throws -> SpaceFolder? {
    guard let settings = settings(), try passes.token() != nil else { return nil }
    let client = SpaceFolderClient(base: settings.base, passes: passes, transport: transport)
    return try SpaceFolder(folder: folder, client: client, world: world)
  }
}
