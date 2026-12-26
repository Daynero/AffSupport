import Foundation

/// Every word a person reads in the macOS app and in its Finder menu, in both languages: nowhere
/// else (`tests/native-words.test.ts`). The Windows twin is `packaging/windows/SotyAgentHost/Words.cs`.
/// The folder of a space takes its words from here too. Only the menu, the badges and the windows of the Finder about it
/// stand in the tables of its extension, `packaging/FolderProvider/Extension/*.lproj`: macOS reads them there by itself.
enum InterfaceLanguage: String {
  case en, uk

  /// The system's language: Ukrainian, or English for everybody else.
  static func ofSystem(_ preferred: [String] = Locale.preferredLanguages) -> InterfaceLanguage {
    let first = preferred.first?.lowercased() ?? ""
    return first == "uk" || first.hasPrefix("uk-") || first.hasPrefix("uk_") ? .uk : .en
  }
}

/// A sentence that is not in a language yet. What stays on the screen is kept as one of these,
/// so that a change of the language says it anew.
enum Phrase: Equatable {
  // The menu
  case openSoty
  case openFolder(String)
  case version(String)
  case openAtLogin
  case openAtLoginBlocked
  case restartSotyNow
  case finderEnable
  case finderSettings
  case quit(String)
  // The icon, for VoiceOver
  case iconOffline(String)
  case iconWorking(String)
  case iconProgress(String, Int)
  case iconNeedsAttention(String)
  // The update
  case updateFinishing
  case updateAfterTask
  case updatePreparing
  case updateFailed
  case updateNeedsAttention
  case updateOffered
  case updateWaiting
  case updateInstalling
  case updateCheck
  case waitingForPrevious
  case waitingForPreviousLocal
  case gettingReady
  case restartQuestion
  case restartExplanation
  case restartConfirm
  case restartCancel
  // A start that failed
  case couldNotStart(String)
  case moveToApplications
  case moveToApplicationsWhy
  case runtimeMissing
  case runtimeMissingAdvice
  case agentExited(Int)
  case agentNotStarted
  case agentNotReady
  case quitButton
  // Finder
  case finderHint
  case finderHintOpen
  case finderHintLater
  case finderBadFiles
  case finderRestarting(FinderDeed)
  case finderUpdating
  case finderUnsupported(FinderDeed)
  case finderNotHandedOver
  case finderInvalidRequest
  case finderFileNotStarted
  case finderStalled
  case finderFileFailed(String)
  case finderSomethingFailed
  case finderNoPermission
  case finderFileGone
  case finderNotSupported
  case finderCannotSave
  case finderDiskFull
  case finderModelMissing
  case finderAnimated
  case finderTooLarge
  case finderFailedDetails
  case finderFailed
  case signIn
  case confirmSignIn
  case ok
  case menuCompress
  case menuCompressTrim
  case menuConvert
  case menuTranscribe
  // The folder of a space, on the disk
  case folderAside
  case folderThrown
  case folderNoteName
  // In the note beside the files
  case folderTurnedOff
  case folderSignedOut
  case folderOtherPerson
  case folderRightLost
  case folderCopied
  case folderNeverSent
  case folderDeleted(String)
  case folderTrashUnread
  case folderAllMayBeMissing
  case folderAllPutAsideByMac
  case folderNoteSpace(String)
  case folderNeverDeleted
  case folderAllLiesAt(String)
  case folderKeptAt(String)
  // In its notices
  case folderShow
  case folderBringBack
  case folderFiles(Int)
  case folderNotSentHere(Int)
  case folderNotSent(Int)
  case folderPutAside(Int)
  case folderPutAsideFromTrash(Int)
  case folderKeptBySystem
  case folderAllKeptBySystem
  case folderAllSafe
  case folderHasLeft
  case folderHowToBringBack
  case folderNoRoomAside
  case folderQuestion(Int, String)
  case folderQuestionMore
  case folderInTrashUntil(String)
  case folderCatalogsStay
  case folderCatalogStaysOn(String)
  case folderCatalogsStayOn(String)
  case folderNewBeside(String)
  case folderAreBack
  case folderIsBack
  case folderWereInLaunches
  case folderWereInTasks
  case folderWereInBoth
  case folderFileWasIn(String)
  case folderInLaunch
  case folderInLaunchNamed(String)
  case folderInLaunches
  case folderInLaunchesNamed(String)
  case folderInTask
  case folderInTaskNamed(String)
  case folderInTasks
  case folderInTasksNamed(String)
  case folderAnd(String, String)
  case folderNoRight
  case folderChanged
  // In its windows of the Finder
  case folderCatalogNeeds(String)
  case folderCatalogsNeed(String)
  case folderCatalogStays
  case folderHasCatalog(String)
  case folderHasCatalogs(Int, String)
  case folderAndMore(String, Int)

  /// A noun as it stands after its number. English has two forms of it, and Ukrainian three.
  enum Counted {
    case files(Int)
    case catalogs(Int)

    private enum Form { case single, one, few, many }
    private static func form(_ count: Int) -> Form {
      if count == 1 { return .single }
      switch (count % 10, count % 100) {
      case (1, let tens) where tens != 11: return .one
      case (2...4, let tens) where !(12...14).contains(tens): return .few
      default: return .many
      }
    }
    var both: (en: String, uk: String) {
      switch self {
      case .files(let count):
        switch Self.form(count) {
        case .single: return ("file", "файл")
        case .one: return ("files", "файл")
        case .few: return ("files", "файли")
        case .many: return ("files", "файлів")
        }
      case .catalogs(let count):
        switch Self.form(count) {
        case .single: return ("catalog", "каталог")
        case .one: return ("catalogs", "каталог")
        case .few: return ("catalogs", "каталоги")
        case .many: return ("catalogs", "каталогів")
        }
      }
    }
    /// What stands for the files in the same sentence.
    var they: (en: String, uk: String) {
      switch self {
      case .files(let count), .catalogs(let count):
        switch Self.form(count) {
        case .single: return ("it is", "він")
        case .one: return ("they are", "він")
        case .few, .many: return ("they are", "вони")
        }
      }
    }
  }

  enum FinderDeed: Equatable {
    case transcribe, compress, compressTrim, convert

    var both: (en: String, uk: String) {
      switch self {
      case .transcribe: return ("transcribe files", "транскрибувати файли")
      case .compress: return ("compress videos", "стискати відео")
      case .compressTrim: return ("compress and trim videos", "стискати й обрізати відео")
      case .convert: return ("convert images", "конвертувати зображення")
      }
    }
  }

  func said(in language: InterfaceLanguage) -> String {
    language == .uk ? both.uk : both.en
  }

  /// For the journal, which is in English.
  var logged: String { both.en }

  var both: (en: String, uk: String) {
    switch self {
    case .openSoty: return ("Open Soty", "Відкрити Soty")
    case .openFolder(let name): return ("Open Folder “\(name)”", "Відкрити папку «\(name)»")
    case .version(let version): return ("Version \(version)", "Версія \(version)")
    case .openAtLogin: return ("Open Soty at Login", "Запускати Soty під час входу")
    case .openAtLoginBlocked:
      return (
        "Open Soty at Login (allow in System Settings)…",
        "Запускати Soty під час входу (дозвольте в системних параметрах)…"
      )
    case .restartSotyNow: return ("Restart Soty now…", "Перезапустити Soty зараз…")
    case .finderEnable: return ("Enable Finder Actions…", "Увімкнути дії у Finder…")
    case .finderSettings: return ("Finder Actions Settings…", "Налаштування дій у Finder…")
    case .quit(let app): return ("Quit \(app)", "Завершити \(app)")

    case .iconOffline(let app): return ("\(app) — not responding", "\(app) — не відповідає")
    case .iconWorking(let app): return ("\(app) — working", "\(app) — працює")
    case .iconProgress(let app, let percent):
      return ("\(app) — \(percent) % done", "\(app) — готово \(percent) %")
    case .iconNeedsAttention(let text):
      return ("\(text) — needs attention", "\(text) — потребує уваги")

    case .updateFinishing: return ("Finishing the Soty update…", "Завершуємо оновлення Soty…")
    case .updateAfterTask:
      return (
        "Soty will finish updating after the current task.",
        "Soty завершить оновлення після поточного завдання."
      )
    case .updatePreparing: return ("Soty is preparing an update…", "Soty готує оновлення…")
    case .updateFailed:
      return (
        "Soty could not finish the update. Try again from the menu.",
        "Не вдалося завершити оновлення Soty. Спробуйте ще раз із меню."
      )
    case .updateNeedsAttention:
      return ("Soty update needs attention…", "Оновлення Soty потребує уваги…")
    case .updateOffered: return ("Update Soty…", "Оновити Soty…")
    case .updateWaiting:
      return ("Waiting for current tasks…", "Чекаємо на завершення поточних завдань…")
    case .updateInstalling: return ("Updating Soty…", "Оновлюємо Soty…")
    case .updateCheck: return ("Check for Soty updates…", "Перевірити оновлення Soty…")
    case .waitingForPrevious:
      return (
        "Soty is waiting for a previous session to close…",
        "Soty чекає, доки закриється попередній сеанс…"
      )
    case .waitingForPreviousLocal:
      return (
        "Soty is waiting for a previous local session to close…",
        "Soty чекає, доки закриється попередній сеанс на цьому Mac…"
      )
    case .gettingReady: return ("Soty is getting ready…", "Soty готується до роботи…")
    case .restartQuestion: return ("Restart Soty now?", "Перезапустити Soty зараз?")
    case .restartExplanation:
      return (
        "Soty will close the previous local session. Any task still running will be marked as interrupted and can be retried safely.",
        "Soty закриє попередній сеанс. Завдання, які ще виконуються, буде позначено як перервані. Їх можна безпечно запустити ще раз."
      )
    case .restartConfirm: return ("Restart Now", "Перезапустити")
    case .restartCancel: return ("Keep Working", "Працювати далі")

    case .couldNotStart(let app): return ("\(app) could not start", "Не вдалося запустити \(app)")
    case .moveToApplications:
      return (
        "Move Soty to Applications before opening it.",
        "Перемістіть Soty в «Програми», перш ніж відкривати."
      )
    case .moveToApplicationsWhy:
      return (
        "Running directly from a DMG or Downloads can make the bundled media tools disappear while a video is being processed. Drag Soty to Applications, then open that installed copy.",
        "Якщо запускати Soty з DMG або «Завантажень», інструменти для відео можуть зникнути під час роботи. Перетягніть Soty в «Програми» й відкрийте звідти."
      )
    case .runtimeMissing:
      return (
        "The bundled media runtime is unavailable.", "Бракує вбудованих інструментів для відео."
      )
    case .runtimeMissingAdvice:
      return (
        "Reinstall Soty in Applications. Your local queue and original files are safe.",
        "Перевстановіть Soty в «Програми». Ваша черга й оригінали файлів у безпеці."
      )
    case .agentExited(let status):
      return (
        "The local agent exited with status \(status).",
        "Локальна частина Soty завершилася з кодом \(status)."
      )
    case .agentNotStarted:
      return (
        "The bundled agent runtime could not be started.",
        "Не вдалося запустити локальну частину Soty."
      )
    case .agentNotReady:
      return (
        "The local agent did not become ready.", "Локальна частина Soty не почала працювати."
      )
    case .quitButton: return ("Quit", "Завершити")

    case .finderHint: return ("The Finder menu is turned off.", "Меню Finder не ввімкнене.")
    case .finderHintOpen: return ("Open Settings", "Відкрити налаштування")
    case .finderHintLater: return ("Not now", "Не зараз")
    case .finderBadFiles:
      return (
        "Soty could not accept these files. Select them in Finder and try again.",
        "Soty не може взяти ці файли. Виберіть їх у Finder і спробуйте ще раз."
      )
    case .finderRestarting(let deed):
      return (
        "Soty is finishing an update and cannot \(deed.both.en) yet. Try again after it restarts.",
        "Soty завершує оновлення й ще не може \(deed.both.uk). Спробуйте після перезапуску."
      )
    case .finderUpdating:
      return (
        "Soty is getting ready to install an update. Try again after it restarts.",
        "Soty готується встановити оновлення. Спробуйте після перезапуску."
      )
    case .finderUnsupported(let deed):
      return (
        "This version of Soty cannot \(deed.both.en) from Finder on this Mac.",
        "Ця версія Soty не може \(deed.both.uk) з Finder на цьому Mac."
      )
    case .finderNotHandedOver:
      return (
        "Soty could not hand the request to its local engine.",
        "Soty не вдалося почати роботу. Спробуйте ще раз."
      )
    case .finderInvalidRequest:
      return (
        "Soty received an invalid Finder request.", "Від Finder надійшов хибний запит."
      )
    case .finderFileNotStarted:
      return (
        "Soty could not start one of the selected files.",
        "Soty не вдалося почати роботу з одним із вибраних файлів."
      )
    case .finderStalled:
      return (
        "A Finder action stopped making progress. Open Soty to check it.",
        "Дія з Finder зупинилася. Відкрийте Soty, щоб перевірити."
      )
    case .finderFileFailed(let name):
      return ("Soty could not process “\(name)”.", "Soty не вдалося обробити «\(name)».")
    case .finderSomethingFailed:
      return ("Soty could not process one of the files.", "Soty не вдалося обробити один із файлів.")
    case .finderNoPermission:
      return (
        "Soty has no access to this file or its folder.",
        "Немає доступу до цього файлу або його папки."
      )
    case .finderFileGone: return ("The file is no longer there.", "Файлу вже немає на місці.")
    case .finderNotSupported:
      return ("This file format is not supported.", "Такий формат файлу не підтримується.")
    case .finderCannotSave:
      return ("Soty cannot save to this folder.", "Немає дозволу зберігати в цю папку.")
    case .finderDiskFull: return ("The disk is full.", "На диску немає місця.")
    case .finderModelMissing:
      return (
        "The speech model is not downloaded. Open Soty to download it.",
        "Мовну модель не завантажено. Відкрийте Soty, щоб завантажити."
      )
    case .finderAnimated:
      return (
        "Animated images are not converted: the animation would be lost.",
        "Анімовані зображення не конвертуються: анімація зникла б."
      )
    case .finderTooLarge:
      return ("The image is too large to convert.", "Зображення завелике для конвертації.")
    case .finderFailedDetails:
      return ("Finder action failed — Details…", "Дія з Finder не вдалася — докладніше…")
    case .finderFailed: return ("Finder action failed", "Дія з Finder не вдалася")
    case .signIn: return ("Sign in to Soty, it’s free", "Увійдіть у Soty, це безкоштовно")
    case .confirmSignIn:
      return (
        "Open Soty to confirm your sign-in, then try again",
        "Відкрийте Soty, щоб підтвердити вхід, і спробуйте ще раз"
      )
    case .ok: return ("OK", "Гаразд")
    case .menuCompress: return ("Compress", "Стиснути")
    case .menuCompressTrim: return ("Compress and trim", "Стиснути й обрізати")
    case .menuConvert: return ("Convert", "Конвертувати")
    case .menuTranscribe: return ("Transcribe", "Транскрибувати")

    // The Ukrainian words of the folder are those of its design, and the English ones are their translation.
    case .folderAside: return ("Soty – not sent", "Soty – не надіслано")
    case .folderThrown: return ("From the trash", "З кошика")
    case .folderNoteName: return ("Why these files are here.txt", "Чому ці файли тут.txt")
    case .folderTurnedOff:
      return ("The folder of the space was turned off.", "Папку простору вимкнули.")
    case .folderSignedOut:
      return (
        "Somebody signed out of Soty on this computer.", "На цьому комп'ютері вийшли із Soty."
      )
    case .folderOtherPerson:
      return ("Another person signed in to Soty.", "У Soty увійшла інша людина.")
    case .folderRightLost:
      return ("There is no access to the space any more.", "Доступу до простору більше немає.")
    case .folderCopied:
      return ("The space was restored from a copy.", "Простір відновили з копії.")
    case .folderNeverSent:
      return (
        "Soty does not have these files: they had not been sent. They are only on this computer.",
        "Цих файлів немає у Soty: вони не встигли надіслатися. Вони лежать лише на цьому комп'ютері."
      )
    case .folderDeleted(let folder):
      return (
        "“\(folder)” has what you deleted. Soty may not have these files any more.",
        "У папці „\(folder)“ те, що ви видалили. У Soty цих файлів уже може не бути."
      )
    case .folderTrashUnread:
      return (
        "The trash may have had files that Soty has erased. Soty could not read them, and macOS put everything aside.",
        "У кошику могли бути файли, яких у Soty вже немає. Soty не змогла їх прочитати, і все відклала macOS."
      )
    case .folderAllMayBeMissing:
      return (
        "Soty may not have even what was sent before. Here is all that was on this computer.",
        "У Soty може не бути й того, що вже надіслалося. Тут лежить усе, що було на цьому комп'ютері."
      )
    case .folderAllPutAsideByMac:
      return (
        "Soty may not have even what was sent before. The folder was off on this Mac, and macOS put the files aside.",
        "У Soty може не бути й того, що вже надіслалося. Папку вимкнули в налаштуваннях Mac, і файли відклала macOS."
      )
    case .folderNoteSpace(let space): return ("Space: \(space)", "Простір: \(space)")
    case .folderNeverDeleted: return ("Soty never deletes them.", "Soty їх ніколи не видаляє.")
    case .folderAllLiesAt(let place):
      return (
        "All that was on this computer: \(place)", "Усе, що було на цьому комп'ютері: \(place)"
      )
    case .folderKeptAt(let place):
      return (
        "macOS has kept a copy of its own here: \(place)", "macOS залишила свою копію тут: \(place)"
      )

    case .folderShow: return ("Show", "Показати")
    case .folderBringBack: return ("Bring back", "Повернути")
    case .folderFiles(let count):
      let files = Counted.files(count).both
      return ("\(count) \(files.en)", "\(count) \(files.uk)")
    case .folderNotSentHere(let count):
      let files = Counted.files(count).both
      let they = Counted.files(count).they
      return (
        "\(count) \(files.en) not sent, \(they.en) on this Mac",
        "\(count) \(files.uk) не надіслано, \(they.uk) на цьому Mac"
      )
    case .folderNotSent(let count):
      let files = Counted.files(count).both
      return ("\(count) \(files.en) not sent", "\(count) \(files.uk) не надіслано")
    case .folderPutAside(let count):
      let files = Counted.files(count).both
      return (
        "\(count) \(files.en) put aside on this Mac", "\(count) \(files.uk) відкладено на цьому Mac"
      )
    case .folderPutAsideFromTrash(let count):
      let files = Counted.files(count).both
      return (
        "\(count) \(files.en) from the trash put aside on this Mac",
        "\(count) \(files.uk) з кошика відкладено на цьому Mac"
      )
    case .folderKeptBySystem:
      return (
        "Not everything was sent. macOS has put these files aside",
        "Не все встигло надіслатися. macOS відклала ці файли"
      )
    case .folderAllKeptBySystem:
      return (
        "macOS has put aside all that was on this Mac", "macOS відклала все, що було на цьому Mac"
      )
    case .folderAllSafe: return ("Your files are safe in Soty", "Файли цілі, вони в Soty")
    case .folderHasLeft:
      return (
        "The folder has left this Mac: another person signed in to Soty.",
        "Папку прибрано з цього Mac: у Soty увійшла інша людина."
      )
    case .folderHowToBringBack:
      return (
        "To bring the folder back, sign in with your account and choose “Open as a folder” in the “Space” menu.",
        "Щоб повернути папку, увійдіть своїм акаунтом і в меню „Простір“ натисніть „Відкрити як папку“."
      )
    case .folderNoRoomAside:
      return (
        "There is no room to put aside what was not sent. Make some, and Soty goes on",
        "Немає місця, щоб відкласти ненадіслані файли. Звільніть його, і Soty продовжить"
      )
    case .folderQuestion(let count, let folder):
      let files = Counted.files(count).both
      return (
        "\(count) \(files.en) left “\(folder)”", "З папки „\(folder)“ зникло \(count) \(files.uk)"
      )
    case .folderQuestionMore:
      return (
        "Delete them from the space for everyone? Answer in Soty",
        "Видалити їх із простору для всіх? Відповідь чекає у Soty"
      )
    case .folderInTrashUntil(let day):
      return ("In the trash of Soty until \(day)", "Лежать у кошику Soty до \(day)")
    case .folderCatalogsStay:
      return (
        "The catalogs stay on the old videos. The new ones lie beside them",
        "Каталоги лишились на старих відео. Нові лежать поруч"
      )
    case .folderCatalogStaysOn(let name):
      return (
        "Catalog \(name) stays on the old video", "Каталог \(name) лишився на старому відео"
      )
    case .folderCatalogsStayOn(let names):
      return (
        "Catalogs \(names) stay on the old video", "Каталоги \(names) лишились на старому відео"
      )
    case .folderNewBeside(let name):
      return ("The new one is beside it: “\(name)”", "Нове поруч: „\(name)“")
    case .folderAreBack: return ("Are back in their place", "Повернулися на місце")
    case .folderIsBack: return ("The file is back in its place", "Файл повернувся на місце")
    case .folderWereInLaunches: return ("Were in launches", "Були в запусках")
    case .folderWereInTasks: return ("Were in tasks", "Були в завданнях")
    case .folderWereInBoth:
      return ("Were in launches and tasks", "Були в запусках та завданнях")
    case .folderFileWasIn(let places):
      return ("The file was in \(places)", "Файл був у \(places)")
    case .folderInLaunch: return ("a launch", "запуску")
    case .folderInLaunchNamed(let name): return ("launch \(name)", "запуску \(name)")
    case .folderInLaunches: return ("launches", "запусках")
    case .folderInLaunchesNamed(let names): return ("launches \(names)", "запусках \(names)")
    case .folderInTask: return ("a task", "завданні")
    case .folderInTaskNamed(let name): return ("task \(name)", "завданні \(name)")
    case .folderInTasks: return ("tasks", "завданнях")
    case .folderInTasksNamed(let names): return ("tasks \(names)", "завданнях \(names)")
    case .folderAnd(let one, let other): return ("\(one) and \(other)", "\(one) та \(other)")
    case .folderNoRight:
      return (
        "You may not delete here. The file is back", "Тут немає права видаляти. Файл повернувся"
      )
    case .folderChanged:
      return (
        "Somebody has changed it. It is back with the new version",
        "Його змінили. Файл повернувся з новою версією"
      )

    case .folderCatalogNeeds(let name):
      return (
        "Catalog \(name) needs this video. Catalogs are deleted in Soty",
        "Відео потрібне каталогу \(name). Каталог видаляють у Soty"
      )
    case .folderCatalogsNeed(let names):
      return (
        "Catalogs \(names) need this video. Catalogs are deleted in Soty",
        "Відео потрібне каталогам \(names). Каталоги видаляють у Soty"
      )
    case .folderCatalogStays:
      return (
        "The catalog stays. It is deleted in Soty", "Каталог лишиться. Видаляють його в Soty"
      )
    case .folderHasCatalog(let name):
      return (
        "The folder has catalog \(name). It stays with its video",
        "У папці каталог \(name). Він і його відео лишаться"
      )
    case .folderHasCatalogs(let count, let names):
      let catalogs = Counted.catalogs(count).both
      return (
        "The folder has \(count) \(catalogs.en): \(names). They stay with their videos",
        "У папці \(count) \(catalogs.uk): \(names). Вони та їхні відео лишаться"
      )
    case .folderAndMore(let names, let rest):
      return ("\(names) and \(rest) more", "\(names) і ще \(rest)")
    }
  }
}
