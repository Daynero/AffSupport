import Foundation

/// What the app itself says about its folders, in a notice of the Mac or in a file. The words themselves stand in
/// `packaging/MenuBar/Words.swift`; here they are put together.
struct FolderWords {
  let phrases: Phrases
  init(_ language: InterfaceLanguage) { phrases = Phrases(language) }
  private func say(_ phrase: Phrase) -> String { phrases.say(phrase) }

  static let notes = Set([InterfaceLanguage.en, .uk].map { FolderWords($0).noteName })
  var noteName: String { say(.folderNoteName) }

  /// Of all the files that were not sent, in the home folder.
  var aside: String { say(.folderAside) }

  /// In it: what was in the trash of the folder.
  var thrown: String { say(.folderThrown) }

  /// Of the names in a place where files were put aside. Another language may be chosen while a folder leaves, and
  /// what goes on after that goes on in the language it was begun in.
  init(of place: URL) {
    let all = place.deletingLastPathComponent().lastPathComponent
    self.init(all == FolderWords(.uk).aside ? .uk : .en)
  }

  func files(_ count: Int) -> String { say(.folderFiles(count)) }

  /// `kept`: where the system itself has laid what it had not handed over. `isAll`: nobody could say what was sent.
  /// `isByMac`: Soty could not read the folder or its trash, and all of it lies where the system has laid it.
  /// `isUnsent`, `isThrown`: what lies beside the note.
  func noteText(
    _ why: FolderRecord.Farewell, space: String, kept: URL?, isAll: Bool = false, isByMac: Bool = false,
    isUnsent: Bool = true, isThrown: Bool = false
  ) -> String {
    var reason: String
    switch why {
    case .turnedOff: reason = say(.folderTurnedOff)
    case .signedOut: reason = say(.folderSignedOut)
    case .otherPerson: reason = say(.folderOtherPerson)
    case .rightLost: reason = say(.folderRightLost)
    case .otherHistory: reason = say(.folderCopied)
    }
    if isAll, why != .otherHistory { reason += " \(say(.folderCopied))" }
    var what: [Phrase] = []
    switch (isAll, isByMac) {
    case (false, _):
      if isUnsent || !isThrown && !isByMac { what.append(.folderNeverSent) }
      if isThrown { what.append(.folderDeleted(thrown)) }
      if isByMac { what.append(.folderTrashUnread) }
    case (true, false): what.append(.folderAllMayBeMissing)
    case (true, true): what.append(.folderAllPutAsideByMac)
    }
    var lines = [say(.folderNoteSpace(space)), reason] + what.map(say) + [say(.folderNeverDeleted)]
    if let kept {
      lines.append(say(isByMac ? .folderAllLiesAt(kept.path) : .folderKeptAt(kept.path)))
    }
    return lines.joined(separator: "\n") + "\n"
  }

  // Notices --------------------------------------------------------------------------------------

  var showButton: String { say(.folderShow) }
  /// `thrown`: so many of them come from the trash of the folder.
  func notSent(_ count: Int, thrown: Int = 0) -> String {
    if thrown > 0 { return say(thrown < count ? .folderPutAside(count) : .folderPutAsideFromTrash(count)) }
    return say(count == 1 ? .folderOneNotSentHere : .folderNotSentHere(count))
  }
  /// While the folder works. Which ones and why stands in its window.
  func unsent(_ count: Int) -> String { say(.folderNotSent(count)) }
  func laidAside(_ count: Int) -> String { "\(say(.folderCopied)) \(say(.folderPutAside(count)))" }
  var keptBySystem: String { say(.folderKeptBySystem) }
  func allKeptBySystem(_ isCopied: Bool) -> String {
    (isCopied ? "\(say(.folderCopied)) " : "") + say(.folderAllKeptBySystem)
  }
  var allSafe: String { say(.folderAllSafe) }
  /// To a person whose folder has left without them. `files`: what has become of these, as far as it is known.
  func otherPerson(_ files: String?) -> String {
    [say(.folderHasLeft), files.map { "\($0)." }, say(.folderHowToBringBack)].compactMap { $0 }.joined(separator: " ")
  }
  /// The folder stays until there is room.
  var noRoomAside: String { say(.folderNoRoomAside) }

  func question(_ question: Board.Question, space: String) -> (title: String, body: String) {
    (say(.folderQuestion(question.files, question.folder ?? space)), say(.folderQuestionMore))
  }

  /// One notice for all that has happened of one kind.
  func event(_ event: Board.Event) -> (title: String, body: String) {
    let entries = event.entries
    guard let last = entries.last else { return ("", "") }
    let title = entries.count == 1 ? last.name : files(entries.count)
    guard entries.count == 1 else {
      switch event.kind {
      case .replaced: return (title, say(.folderCatalogsStay))
      case .returned: return (title, say(.folderAreBack))
      case .launched:
        guard entries.contains(where: { $0.tasks != nil }) else { return (title, say(.folderWereInLaunches)) }
        let isInLaunches = entries.contains { $0.reason != .launched([]) }
        return (title, say(isInLaunches ? .folderWereInBoth : .folderWereInTasks))
      }
    }
    return (title, text(last, event.kind))
  }
  /// The place of a file, as a phrase without names and with them.
  private struct Place {
    let one: Phrase, oneNamed: (String) -> Phrase
    let many: Phrase, manyNamed: (String) -> Phrase
    static let launches = Place(
      one: .folderInLaunch, oneNamed: Phrase.folderInLaunchNamed, many: .folderInLaunches,
      manyNamed: Phrase.folderInLaunchesNamed)
    static let tasks = Place(
      one: .folderInTask, oneNamed: Phrase.folderInTaskNamed, many: .folderInTasks,
      manyNamed: Phrase.folderInTasksNamed)
  }
  /// запусках „А“, „Б“ і ще 8, and the word alone when none of them has a name.
  private func used(_ names: [String], _ place: Place) -> String {
    let named = names.filter { !$0.isEmpty }
    if named.isEmpty { return say(names.count > 1 ? place.many : place.one) }
    let list = phrases.list(named, of: names.count)
    return say(names.count == 1 ? place.oneNamed(list) : place.manyNamed(list))
  }
  private func text(_ entry: Board.Entry, _ kind: Board.Kind) -> String {
    switch entry.reason {
    case .inUse(let names) where kind == .replaced:
      let list = phrases.list(names, of: names.count)
      let stays = say(names.count == 1 ? .folderCatalogStaysOn(list) : .folderCatalogsStayOn(list))
      return stays + (entry.newName.map { ". \(say(.folderNewBeside($0)))" } ?? "")
    case .inUse(let names) where !names.isEmpty: return phrases.held(by: names)
    case .catalog: return phrases.catalog
    case .launched(let launches):
      let tasks = entry.tasks ?? []
      let inLaunches = launches.isEmpty && !tasks.isEmpty ? nil : used(launches, .launches)
      let inTasks = tasks.isEmpty ? nil : used(tasks, .tasks)
      if let inLaunches, let inTasks { return say(.folderFileWasIn(say(.folderAnd(inLaunches, inTasks)))) }
      return say(.folderFileWasIn(inLaunches ?? inTasks ?? ""))
    case .noRight: return say(.folderNoRight)
    case .changed: return say(.folderChanged)
    default: return say(.folderIsBack)
    }
  }
  var bringBackButton: String { say(.folderBringBack) }

  func left(_ left: Board.Left) -> (title: String, body: String) {
    let format = DateFormatter()
    format.locale = Locale(identifier: phrases.language.rawValue)
    format.setLocalizedDateFormatFromTemplate("dMMMM")
    let day = format.string(from: Date(timeIntervalSince1970: left.until))
    return (files(left.files), say(.folderInTrashUntil(day)))
  }
}
