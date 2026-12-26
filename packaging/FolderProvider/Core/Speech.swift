import Foundation

/// The language that was chosen in Soty. The extension cannot open the files of the app, and so the app writes it down
/// where both can read. macOS takes the texts of the menu and of the windows from the tables of the extension in the
/// language of the system; the tables have each text a second time, under `other.`, in the other language.
struct Speech: Codable, Equatable {
  static let version = 1
  var version = Speech.version
  let language: String
  /// That of the system when this was written: with another one the tables are read another way round.
  let system: String
  /// Grows with every change. The system listens to nothing about the folder that has no greater number.
  let number: Int

  private static func file(_ group: URL) -> URL { group.appendingPathComponent("language.json") }

  /// nil: nothing is chosen that this Soty knows, and the folder speaks as macOS does.
  init?(group: URL) {
    guard let bytes = try? Data(contentsOf: Self.file(group)),
      let speech = try? JSONDecoder().decode(Speech.self, from: bytes), speech.version == Self.version
    else { return nil }
    self = speech
  }
  private init(language: String, system: String, number: Int) {
    (self.language, self.system, self.number) = (language, system, number)
  }

  static func save(_ language: InterfaceLanguage, system: InterfaceLanguage, group: URL) throws {
    let old = Speech(group: group)
    if let old, old.language == language.rawValue, old.system == system.rawValue { return }
    let new = Speech(language: language.rawValue, system: system.rawValue, number: try last(group) + 1)
    try Durable.replace(file(group), with: JSONEncoder().encode(new))
  }

  /// Also out of a file that says nothing else to this Soty: the system listens to no smaller number than the last. A
  /// file that is there and cannot be read now is not a file that is not there.
  private static func last(_ group: URL) throws -> Int {
    struct Number: Decodable { let number: Int }
    do {
      let bytes = try Data(contentsOf: file(group))
      return (try? JSONDecoder().decode(Number.self, from: bytes))?.number ?? 0
    } catch CocoaError.fileReadNoSuchFile {
      return 0
    }
  }

  /// The language in which macOS reads the tables: the first of the person's that they have.
  static func tables(_ preferred: [String] = Locale.preferredLanguages) -> InterfaceLanguage {
    .ofSystem(Array(Bundle.preferredLocalizations(from: ["en", "uk"], forPreferences: preferred).prefix(1)))
  }

  /// `tables`: the language in which macOS shows the texts of the extension.
  func isOther(than tables: InterfaceLanguage) -> Bool {
    InterfaceLanguage(rawValue: language).map { $0 != tables } ?? false
  }
}
