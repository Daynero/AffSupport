import Foundation

/// The windows of the Finder can only show a text that is there already, and cannot count. The Ukrainian texts are
/// those of DESIGN section 8; the English ones are their translation.
struct Phrases {
  let isUkrainian: Bool
  init(_ language: String?) { isUkrainian = language?.hasPrefix("uk") ?? false }

  /// Before a video of a catalogue is deleted, and at the video.
  func held(by catalogs: [String]) -> String {
    let names = list(catalogs, of: catalogs.count)
    if catalogs.count == 1 {
      return isUkrainian
        ? "Відео потрібне каталогу \(names). Каталог видаляють у Soty"
        : "Catalogue \(names) needs this video. Catalogues are deleted in Soty"
    }
    return isUkrainian
      ? "Відео потрібне каталогам \(names). Каталоги видаляють у Soty"
      : "Catalogues \(names) need this video. Catalogues are deleted in Soty"
  }

  var catalog: String {
    isUkrainian ? "Каталог лишиться. Видаляють його в Soty" : "The catalogue stays. It is deleted in Soty"
  }

  /// Before a folder with catalogues is deleted: how many there are, and the first two by name.
  func folder(_ count: Int, first: [String]) -> String {
    let names = list(first, of: count)
    if count == 1 {
      return isUkrainian
        ? "У теці каталог \(names). Він і його відео лишаться"
        : "The folder has catalogue \(names). It stays with its video"
    }
    let word = Self.plural(count, "каталог", "каталоги", "каталогів")
    return isUkrainian
      ? "У теці \(count) \(word): \(names). Вони та їхні відео лишаться"
      : "The folder has \(count) catalogues: \(names). They stay with their videos"
  }

  /// „А“, „Б“ і ще 8
  func list(_ names: [String], of count: Int) -> String {
    let named = names.prefix(2).map { isUkrainian ? "„\($0)“" : "“\($0)”" }.joined(separator: ", ")
    let rest = count - min(names.count, 2)
    if rest <= 0 { return named }
    return named + (isUkrainian ? " і ще \(rest)" : " and \(rest) more")
  }

  static func plural(_ n: Int, _ one: String, _ few: String, _ many: String) -> String {
    switch (n % 10, n % 100) {
    case (1, let tens) where tens != 11: return one
    case (2...4, let tens) where !(12...14).contains(tens): return few
    default: return many
    }
  }
}
