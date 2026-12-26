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

  /// In it: what was in the trash of the folder.
  var thrown: String { say("З кошика", "From the trash") }

  func files(_ count: Int) -> String {
    isUkrainian
      ? "\(count) \(Phrases.plural(count, "файл", "файли", "файлів"))" : "\(count) \(count == 1 ? "file" : "files")"
  }

  private var copied: String { say("Простір відновили з копії.", "The space was restored from a copy.") }

  /// `kept`: where the system itself has laid what it had not handed over. `isAll`: nobody could say what was sent.
  /// `isByMac`: Soty could not read the folder or its trash, and all of it lies where the system has laid it.
  /// `isUnsent`, `isThrown`: what lies beside the note.
  func noteText(
    _ why: FolderRecord.Farewell, space: String, kept: URL?, isAll: Bool = false, isByMac: Bool = false,
    isUnsent: Bool = true, isThrown: Bool = false
  ) -> String {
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
    var what: [String] = []
    switch (isAll, isByMac) {
    case (false, _):
      if isUnsent || !isThrown && !isByMac {
        what.append(
          say(
            "Цих файлів немає у Soty: вони не встигли надіслатися. Вони лежать лише на цьому комп'ютері.",
            "Soty does not have these files: they had not been sent. They are only on this computer."))
      }
      if isThrown {
        what.append(
          say(
            "У теці „\(thrown)“ те, що ви видалили. У Soty цих файлів уже може не бути.",
            "“\(thrown)” has what you deleted. Soty may not have these files any more."))
      }
      if isByMac {
        what.append(
          say(
            "У кошику могли бути файли, яких у Soty вже немає. Soty не змогла їх прочитати, і все відклала macOS.",
            "The trash may have had files that Soty has erased. Soty could not read them, and macOS put everything aside."))
      }
    case (true, false):
      what.append(
        say(
          "У Soty може не бути й того, що вже надіслалося. Тут лежить усе, що було на цьому комп'ютері.",
          "Soty may not have even what was sent before. Here is all that was on this computer."))
    case (true, true):
      what.append(
        say(
          "У Soty може не бути й того, що вже надіслалося. Теку вимкнули в налаштуваннях Mac, і файли відклала macOS.",
          "Soty may not have even what was sent before. The folder was off on this Mac, and macOS put the files aside."))
    }
    var lines =
      [say("Простір: \(space)", "Space: \(space)"), reason] + what
      + [say("Soty їх ніколи не видаляє.", "Soty never deletes them.")]
    if let kept {
      lines.append(
        isByMac
          ? say("Усе, що було на цьому комп'ютері: \(kept.path)", "All that was on this computer: \(kept.path)")
          : say("macOS залишила свою копію тут: \(kept.path)", "macOS has kept a copy of its own here: \(kept.path)"))
    }
    return lines.joined(separator: "\n") + "\n"
  }

  // Notices --------------------------------------------------------------------------------------

  var showButton: String { say("Показати", "Show") }
  /// `thrown`: so many of them come from the trash of the folder.
  func notSent(_ count: Int, thrown: Int = 0) -> String {
    if thrown > 0, thrown < count {
      return say("\(files(count)) відкладено на цьому Mac", "\(files(count)) put aside on this Mac")
    }
    if thrown > 0 {
      return say(
        "\(files(count)) з кошика відкладено на цьому Mac", "\(files(count)) from the trash put aside on this Mac")
    }
    return say(
      "\(files(count)) не надіслано, вони на цьому Mac",
      "\(files(count)) not sent; \(count == 1 ? "it is" : "they are") on this Mac")
  }
  /// While the folder works. Which ones and why stands in its window.
  func unsent(_ count: Int) -> String { say("\(files(count)) не надіслано", "\(files(count)) not sent") }
  func laidAside(_ count: Int) -> String {
    "\(copied) " + say("\(files(count)) відкладено на цьому Mac", "\(files(count)) put aside on this Mac")
  }
  var keptBySystem: String {
    say("Не все встигло надіслатися. macOS відклала ці файли", "Not everything was sent. macOS has put these files aside")
  }
  func allKeptBySystem(_ isCopied: Bool) -> String {
    (isCopied ? "\(copied) " : "")
      + say("macOS відклала все, що було на цьому Mac", "macOS has put aside all that was on this Mac")
  }
  var allSafe: String { say("Файли цілі, вони в Soty", "Your files are safe in Soty") }
  /// To a person whose folder has left without them. `files`: what has become of these, as far as it is known.
  func otherPerson(_ files: String?) -> String {
    [
      say(
        "Папку прибрано з цього Mac: у Soty увійшла інша людина.",
        "The folder has left this Mac: another person signed in to Soty."),
      files.map { "\($0)." },
      say(
        "Щоб повернути папку, увійдіть своїм акаунтом і в меню „Простір“ натисніть „Відкрити як папку“.",
        "To bring the folder back, sign in with your account and choose “Open as a folder” in the “Space” menu."),
    ].compactMap { $0 }.joined(separator: " ")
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
      case .launched:
        guard entries.contains(where: { $0.tasks != nil }) else {
          return (title, say("Були в запусках", "Were in launches"))
        }
        let isInLaunches = entries.contains { $0.reason != .launched([]) }
        return (
          title,
          isInLaunches
            ? say("Були в запусках та завданнях", "Were in launches and tasks")
            : say("Були в завданнях", "Were in tasks")
        )
      }
    }
    return (title, text(last, event.kind))
  }
  /// запусках „А“, „Б“ і ще 8, and the word alone when none of them has a name.
  private func used(_ names: [String], _ one: String, _ many: String) -> String {
    let named = names.filter { !$0.isEmpty }
    if !named.isEmpty { return "\(names.count == 1 ? one : many) \(phrases.list(named, of: names.count))" }
    return names.count > 1 ? many : say(one, "a \(one)")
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
    case .launched(let launches):
      let tasks = entry.tasks ?? []
      var places: [String] = []
      if !launches.isEmpty || tasks.isEmpty {
        places.append(used(launches, say("запуску", "launch"), say("запусках", "launches")))
      }
      if !tasks.isEmpty { places.append(used(tasks, say("завданні", "task"), say("завданнях", "tasks"))) }
      return say("Файл був у ", "The file was in ") + places.joined(separator: say(" та ", " and "))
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
