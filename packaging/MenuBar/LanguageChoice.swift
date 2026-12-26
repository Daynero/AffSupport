import AppKit
import Foundation

/// The language of the menu, the windows and the Finder menu: the one the person chose last in Soty
/// on the web, else the system's. The page tells the agent (`packages/shared/src/interface-language.ts`),
/// the agent writes the file, and the app reads it on its 3-second timer and before it shows the menu.
final class LanguageChoice {
  static let fileName = "interface-language.json"

  private let file: URL
  private(set) var current: InterfaceLanguage
  private var chosen: InterfaceLanguage?

  init(directory: URL) {
    file = directory.appendingPathComponent(Self.fileName)
    current = .ofSystem()
    poll()
    tellFinderMenu()
  }

  /// Whether the language is another one now. A file that cannot be read changes nothing.
  @discardableResult
  func poll() -> Bool {
    chosen = read() ?? chosen
    let next = chosen ?? .ofSystem()
    guard next != current else { return false }
    current = next
    tellFinderMenu()
    return true
  }

  private func read() -> InterfaceLanguage? {
    guard let data = try? Data(contentsOf: file), data.count < 4_096,
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      object["version"] as? Int == 1, let language = object["language"] as? String
    else { return nil }
    return InterfaceLanguage(rawValue: language)
  }

  private func tellFinderMenu() {
    guard let app = Bundle.main.bundleIdentifier else { return }
    FinderMenuLanguage.tell(current, app: app)
  }
}
