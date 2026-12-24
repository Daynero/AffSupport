import Foundation

/// What the app itself says about its folders, in a notice of the Mac or in a file. The Ukrainian texts are those of
/// DESIGN; the English ones are their translation.
struct FolderWords {
  let isUkrainian: Bool
  let phrases: Phrases
  init(_ language: String?) {
    phrases = Phrases(language)
    isUkrainian = phrases.isUkrainian
  }
  private func say(_ ukrainian: String, _ english: String) -> String { isUkrainian ? ukrainian : english }

  private static let names = (ukrainian: "Чому ці файли тут.txt", english: "Why these files are here.txt")
  static let notes: Set<String> = [names.ukrainian, names.english]
  var noteName: String { say(Self.names.ukrainian, Self.names.english) }

  /// Of all the files that were not sent, in the home folder.
  var aside: String { say("Soty – не надіслано", "Soty – not sent") }

  func files(_ count: Int) -> String {
    isUkrainian
      ? "\(count) \(Phrases.plural(count, "файл", "файли", "файлів"))" : "\(count) \(count == 1 ? "file" : "files")"
  }

  private var copied: String { say("Простір відновили з копії.", "The space was restored from a copy.") }

  /// `kept`: where the system itself has laid what it had not handed over. `isAll`: nobody could say what was sent.
  func noteText(_ why: FolderRecord.Farewell, space: String, kept: URL?, isAll: Bool = false) -> String {
    var reason: String
    switch why {
    case .turnedOff: reason = say("Теку простору вимкнули.", "The folder of the space was turned off.")
    case .signedOut: reason = say("На цьому комп'ютері вийшли із Soty.", "Somebody signed out of Soty on this computer.")
    case .otherPerson: reason = say("У Soty увійшла інша людина.", "Another person signed in to Soty.")
    case .rightLost:
      reason = say("Доступу до простору більше немає.", "There is no access to the space any more.")
    case .otherHistory: reason = copied
    }
    if isAll, why != .otherHistory { reason += " \(copied)" }
    var lines = [
      say("Простір: \(space)", "Space: \(space)"), reason,
      isAll
        ? say(
          "У Soty може не бути й того, що вже надіслалося. Тут лежить усе, що було на цьому комп'ютері.",
          "Soty may not have even what was sent before. Here is all that was on this computer.")
        : say(
          "Цих файлів немає у Soty: вони не встигли надіслатися. Вони лежать лише на цьому комп'ютері.",
          "Soty does not have these files: they had not been sent. They are only on this computer."),
      say("Soty їх ніколи не видаляє.", "Soty never deletes them.")
    ]
    if let kept {
      lines.append(say("macOS залишила свою копію тут: \(kept.path)", "macOS has kept a copy of its own here: \(kept.path)"))
    }
    return lines.joined(separator: "\n") + "\n"
  }

  // Notices --------------------------------------------------------------------------------------

  var showButton: String { say("Показати", "Show") }
  func notSent(_ count: Int) -> String {
    say(
      "\(files(count)) не надіслано, вони на цьому Mac",
      "\(files(count)) not sent; \(count == 1 ? "it is" : "they are") on this Mac")
  }
  func laidAside(_ count: Int) -> String {
    "\(copied) " + say("\(files(count)) відкладено на цьому Mac", "\(files(count)) put aside on this Mac")
  }
  var keptBySystem: String {
    say("Не все встигло надіслатися. macOS відклала ці файли", "Not everything was sent. macOS has put these files aside")
  }
  /// The folder stays until there is room.
  var noRoomAside: String {
    say(
      "Немає місця, щоб відкласти ненадіслані файли. Звільніть його, і Soty продовжить",
      "There is no room to put aside what was not sent. Make some, and Soty goes on")
  }

  func question(_ question: Board.Question, space: String) -> (title: String, body: String) {
    let folder = question.folder ?? space
    return (
      say("З папки „\(folder)“ зникло \(files(question.files))", "\(files(question.files)) left “\(folder)”"),
      say("Видалити їх із простору для всіх? Відповідь чекає у Soty", "Delete them from the space for everybody? Answer in Soty")
    )
  }

  /// One notice for all that has happened of one kind.
  func event(_ event: Board.Event) -> (title: String, body: String) {
    let entries = event.entries
    guard let last = entries.last else { return ("", "") }
    let title = entries.count == 1 ? last.name : files(entries.count)
    guard entries.count == 1 else {
      switch event.kind {
      case .replaced:
        return (title, say("Каталоги лишились на старих відео. Нові лежать поруч", "The catalogues stay on the old videos. The new ones lie beside them"))
      case .returned: return (title, say("Повернулися на місце", "Are back in their place"))
      case .launched: return (title, say("Були в запусках", "Were in launches"))
      }
    }
    return (title, text(last, event.kind))
  }
  private func text(_ entry: Board.Entry, _ kind: Board.Kind) -> String {
    switch entry.reason {
    case .inUse(let names) where kind == .replaced:
      let stays =
        names.count == 1
        ? say("Каталог \(phrases.list(names, of: 1)) лишився на старому відео", "Catalogue \(phrases.list(names, of: 1)) stays on the old video")
        : say("Каталоги \(phrases.list(names, of: names.count)) лишились на старому відео", "Catalogues \(phrases.list(names, of: names.count)) stay on the old video")
      return stays + (entry.newName.map { say(". Нове поруч: „\($0)“", ". The new one is beside it: “\($0)”") } ?? "")
    case .inUse(let names) where !names.isEmpty: return phrases.held(by: names)
    case .catalog: return phrases.catalog
    case .launched(let names):
      return names.count == 1
        ? say("Файл був у запуску \(phrases.list(names, of: 1))", "The file was in launch \(phrases.list(names, of: 1))")
        : say("Файл був у запусках \(phrases.list(names, of: names.count))", "The file was in launches \(phrases.list(names, of: names.count))")
    case .noRight:
      return say("Тут немає права видаляти. Файл повернувся", "You may not delete here. The file is back")
    case .changed:
      return say("Його змінили. Файл повернувся з новою версією", "Somebody has changed it. It is back with the new version")
    default: return say("Файл повернувся на місце", "The file is back in its place")
    }
  }
  var bringBackButton: String { say("Повернути", "Bring back") }

  func left(_ left: Board.Left) -> (title: String, body: String) {
    let format = DateFormatter()
    format.locale = Locale(identifier: isUkrainian ? "uk" : "en")
    format.setLocalizedDateFormatFromTemplate("dMMMM")
    let day = format.string(from: Date(timeIntervalSince1970: left.until))
    return (
      files(left.files),
      say("Лежать у кошику Soty до \(day)", "In the trash of Soty until \(day)")
    )
  }
}
