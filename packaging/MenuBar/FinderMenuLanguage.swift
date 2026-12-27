import AppKit

/// How the app tells its Finder menu the language. The extension lives in a sandbox of its own and
/// cannot read the file of the app, so the word lies on a pasteboard with a name of this app alone.
enum FinderMenuLanguage {
  private static let rememberedKey = "interfaceLanguage"

  private static func board(_ app: String) -> NSPasteboard {
    NSPasteboard(name: .init("\(app).interface-language"))
  }

  static func tell(_ language: InterfaceLanguage, app: String) {
    let board = board(app)
    board.clearContents()
    board.setString(language.rawValue, forType: .string)
  }

  /// Read each time the menu opens. The last word is remembered: the board is gone after a restart
  /// of the Mac, until Soty runs again.
  static func heard(app: String) -> InterfaceLanguage {
    if let word = board(app).string(forType: .string), let language = InterfaceLanguage(rawValue: word) {
      if UserDefaults.standard.string(forKey: rememberedKey) != word {
        UserDefaults.standard.set(word, forKey: rememberedKey)
      }
      return language
    }
    return UserDefaults.standard.string(forKey: rememberedKey).flatMap(InterfaceLanguage.init) ?? .ofSystem()
  }
}
