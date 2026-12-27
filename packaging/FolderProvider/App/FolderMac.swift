import Foundation

/// All that the app asks of macOS about its folders. What is behind it decides nothing.
protocol FolderMac: AnyObject {
  func domains() async throws -> [MacDomain]
  /// An error whose `isEarly` is true goes by itself: the system has not seen the new extension yet.
  func add(_ domain: String, name: String) async throws
  /// What the system has not handed over yet it lays aside by itself, and says where. `keepsAll`: every file whose
  /// content lies on this disk, handed over or not.
  func remove(_ domain: String, keepsAll: Bool) async throws -> URL?
  /// The extension is to look what is new, and is started for it.
  func signal(_ domain: String) async
  /// Whether the system has heard it.
  @discardableResult func resolved(_ domain: String, _ trouble: MacTrouble) async -> Bool
  /// Everything is offered to the extension once more.
  func offerAgain(_ domain: String) async throws
  /// The content of a file is given to the extension once more. False: it is not on this disk.
  func handOver(_ domain: String, _ item: String) async throws -> Bool

  /// What the system has not handed over yet.
  func unsent(_ domain: String) async throws -> [MacFile]
  /// How far all of it is that goes up; nil when the system does not say.
  func sent(_ domain: String) -> Double?
  /// Files whose content lies on this disk. The system does not say how large they are.
  func onDisk(_ domain: String) async throws -> [MacFile]
  /// Of an item, and of the whole folder without one.
  func place(_ domain: String, _ item: String?) async -> URL?
  /// The content, or the list of a folder, is on this disk: to read it brings nothing from the server.
  func isHere(_ file: URL) -> Bool
  func opened(_ file: URL) -> Date?
  /// False: it is open, or not sent yet.
  func evict(_ domain: String, _ item: String) async -> Bool
  func fetch(_ domain: String, _ item: String) async throws
  func freeRoom() -> Int64
  /// It runs on a battery that is to be spared.
  func isSparing() -> Bool
  func stayAwake(_ isBusy: Bool)

  /// In the Finder.
  func show(_ file: URL) async
  /// In the browser.
  func open(_ address: URL) async
  /// The system asks the person once, whether Soty may show notices.
  func askForNotices() async
  func tell(_ notice: MacNotice) async
  /// It is no longer true.
  func withdraw(_ notice: String) async
}

enum MacTrouble: Equatable { case signIn, held, room, offline }
struct MacEarly: Error {}

struct MacDomain: Equatable {
  let id: String
  let isEnabled: Bool
}
struct MacFile: Equatable {
  let id: String
  var name: String
  var parent: String?
  var size: Int64 = 0
  var isFolder = false
  /// On its way up.
  var fraction: Double?
  /// On its way down, and nothing of it is only here.
  var isComing = false
}
/// A new one with the same `id` takes the place of the old.
struct MacNotice: Equatable {
  let id: String
  let title: String
  let body: String
  let click: Click
  var button: Button?
  struct Button: Equatable {
    let title: String
    let click: Click
  }
  enum Click: Codable, Equatable {
    case address(URL)
    case folder(URL)
    /// «Повернути»: all that was deleted together.
    case bringBack(domain: String, group: String)
  }
}

/// The socket of the signals. A word from a socket that was closed is not handed on.
protocol FolderWire: AnyObject {
  func open(_ address: URL)
  func send(_ text: String)
  func close()
}
