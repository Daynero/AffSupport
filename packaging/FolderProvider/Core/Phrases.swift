import Foundation

/// The windows of the Finder can only show a text that is there already, and cannot count. The words themselves stand
/// in `packaging/MenuBar/Words.swift`; here they are put together.
struct Phrases {
  let language: InterfaceLanguage
  init(_ language: InterfaceLanguage) { self.language = language }
  /// macOS shows the texts of the extension in a language of its own choice, and Soty may speak the other one.
  var other: Phrases { Phrases(language == .uk ? .en : .uk) }
  func say(_ phrase: Phrase) -> String { phrase.said(in: language) }

  /// Before a video of a catalogue is deleted, and at the video.
  func held(by catalogs: [String]) -> String {
    let names = list(catalogs, of: catalogs.count)
    return say(catalogs.count == 1 ? .folderCatalogNeeds(names) : .folderCatalogsNeed(names))
  }

  var catalog: String { say(.folderCatalogStays) }

  /// Before a folder with catalogues is deleted: how many there are, and the first two by name.
  func folder(_ count: Int, first: [String]) -> String {
    let names = list(first, of: count)
    return say(count == 1 ? .folderHasCatalog(names) : .folderHasCatalogs(count, names))
  }

  /// „А“, „Б“ і ще 8
  func list(_ names: [String], of count: Int) -> String {
    let named = names.prefix(2).map { language == .uk ? "„\($0)“" : "“\($0)”" }.joined(separator: ", ")
    let rest = count - min(names.count, 2)
    return rest <= 0 ? named : say(.folderAndMore(named, rest))
  }
}
