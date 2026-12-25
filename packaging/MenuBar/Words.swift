import Foundation

/// Every word a person reads in the macOS app and in its Finder menu, in both languages: nowhere
/// else (`tests/native-words.test.ts`). The Windows twin is `packaging/windows/SotyAgentHost/Words.cs`.
/// The folder of a space has its own words, in `packaging/FolderProvider`.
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
    }
  }
}
