import Foundation
import os

/// One space as a folder: every question of the system is answered here, and the extension only translates it.
///
/// What holds for all of it: a success is never said about something the server does not have, a file is never
/// called gone unless the journal says so, and a deletion reaches the server only through `settle`.
final class SpaceFolder {
  /// What the core cannot do by itself.
  struct World {
    var clock: () -> Date = Date.init
    var sleep: (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }
    /// The file in the folder; nil when it cannot be found or seen.
    var place: (String) async -> URL? = { _ in nil }
    var isHere: (URL) -> Bool = Stillness.isHere
    /// Whose file lies there; nil when nobody can say.
    var holder: (URL) async -> String? = { _ in nil }
    /// Of a large film it takes seconds, and the space goes on meanwhile.
    var read: (URL) async throws -> FileContent = { try FileContent(of: $0) }
  }
  /// The id of the space itself, for a `World` that is made before the folder is: the system has a name of its own
  /// for it.
  final class Ground {
    weak var folder: SpaceFolder?
    var id: String? { try? folder?.mirror.root }
  }

  enum Trouble: Error, Equatable {
    /// No connection, or the server is not well. It goes on by itself.
    case unreachable
    /// Its time has not come, and nobody has asked the server. It says nothing about the connection.
    case rests
    case signIn
    case room
    /// It waits for the person, or for `settle`. The system is quiet about it until it is told that it may ask again.
    case waits
    /// Somebody is still writing into it. The same as `waits`, and `settle` looks when it is finished.
    case unfinished
    /// An error at the file.
    case refused(String?)
  }

  enum Reply: Equatable {
    /// `fetch`: the content on the disk is not that of the row.
    case item(SpaceItem, fetch: Bool)
    /// It is no longer in the folder, and that is right.
    case removed
    /// The deletion was refused, and so it comes back.
    case back(SpaceItem, Removal.Return)
    case noSuchItem
    /// It stays on this computer only.
    case excluded
    case trouble(Trouble)
  }

  struct Newcomer {
    enum Kind: Equatable { case folder, file, link }
    /// The number of the system for a file that has no id yet.
    var template: String
    var parent: String
    let name: String
    let kind: Kind
    /// nil: a folder, or a file whose content is not on this disk.
    var file: URL?
    var savedAt: Date
    var mayExist = false
    var isFromTrash = false
    /// Soty has erased it before, and somebody may have brought the same back meanwhile.
    var isAnew: Bool { template.hasPrefix("lost:") }
    /// The number it had then.
    var old: String? { isAnew ? String(template.dropFirst("lost:".count)) : nil }
  }
  struct Edit {
    var id: String
    /// Only what the person has changed.
    var name: String?
    var parent: String?
    var file: URL?
    /// The version the system had on the disk before.
    var base: String?
    var savedAt: Date
    /// Where it lies and how it is called now, for a file the space has lost meanwhile. Empty: in the trash.
    var home: (parent: String, name: String)
    /// It lay in the trash of this Mac before.
    var isFromTrash = false
    var isFolder = false
  }

  /// How long a file waits for the one it replaces to go, before it takes another name: the quiet that ends a
  /// deletion, and the longest answer to it.
  static let courtesy = Deletions.quiet + SpaceFolderClient.longPatience
  static let look: TimeInterval = 0.25
  /// The trash of Soty keeps a file so long (migration 20270421100000).
  static let trash: TimeInterval = 86_400

  let mirror: Mirror
  let outbox: Outbox
  let deletions: Deletions
  let board: Board
  private let client: SpaceFolderClient
  private let journal: Journal
  private let courier: Courier
  let world: World
  private let tidied: URL
  private let uploads = Gate(2)
  /// The keys of what is being sent or waits for its turn, and how many calls each has: the system may ask again before
  /// the call it took back is over. Only the extension sends files, and it is one process.
  private let sending = OSAllocatedUnfairLock(initialState: [String: Int]())
  private let settling = Gate(1)
  /// Of this process.
  private var hasSettled = false
  let absences = OSAllocatedUnfairLock(initialState: [String: Absence]())
  /// What the system has been told to take off this disk.
  let taken = OSAllocatedUnfairLock(initialState: Taken())
  /// What each call of the system is making in the space, until it has its answer: see `answering`.
  let births = OSAllocatedUnfairLock(initialState: [UUID: [Birth]]())
  @TaskLocal static var call: UUID?
  /// The folders that go to the space anew just now.
  let renewals = OSAllocatedUnfairLock(initialState: [String: Task<String, Error>]())

  /// `folder` belongs to this space alone and is shared by the app and the extension.
  init(folder: URL, client: SpaceFolderClient, world: World = World()) throws {
    mirror = try Mirror(folder: folder)
    outbox = try Outbox(folder: folder)
    deletions = try Deletions(folder: folder.appendingPathComponent("deletions"), mirror: mirror)
    board = try Board(folder: folder.appendingPathComponent("board"))
    (self.client, self.world, tidied) = (client, world, folder.appendingPathComponent("tidied"))
    journal = Journal(client: client, mirror: mirror, outbox: outbox)
    courier = Courier(client: client, outbox: outbox, mirror: mirror, clock: world.clock, sleep: world.sleep)
  }

  // New --------------------------------------------------------------------------------------------

  func create(_ asked: Newcomer, progress: @escaping (Int64) -> Void = { _ in }) async throws -> Reply {
    var new = asked
    new.parent = try outbox.heir(of: asked.parent, mirror)
    // It goes there anew just now, and the system has taken it for one that it does not know.
    if !new.isAnew, try outbox.intent(Outbox.creation("lost:\(new.template)")) != nil || isGoingAnew(new.template) {
      new.template = "lost:\(new.template)"
    }
    return try await answer(new.template, new.name, in: new.parent) { [new] in
      var new = new
      let unwanted = Unwanted(new.name, isLink: new.kind == .link, isFolder: new.kind == .folder)
      if let unwanted, !(new.mayExist && unwanted == .catalog) {
        if unwanted == .program { try self.trouble(at: new.template, new.name, "PROGRAM", in: new.parent) }
        return .excluded
      }
      let epoch = try await self.epoch()
      // Who sends it anew has looked for its folder.
      if !asked.isAnew { new.parent = try await self.landing(new.parent) }
      let key = Outbox.creation(new.template)
      // The system asks for the same creation again when it has not heard the answer. Under its old number it asks for
      // what has gone to the space anew, when it has heard that this one is gone and there was a change here.
      func made() async throws -> Reply? {
        let made = try self.outbox.created(new.template) ?? self.outbox.created("lost:\(new.template)")
        guard let id = made, let row = try await self.known(id), try self.mirror.isLive(id) else { return nil }
        guard let file = new.file else { return .item(row, fetch: false) }
        // Nothing is written over what somebody else has there: it lies beside that. Unless it is the very content that
        // has gone into it, and the answer to that was lost.
        if try self.outbox.isGuest(id) {
          let content = try await self.world.read(file).id
          // It may have changed while this was being read, or somebody may have thrown it away.
          guard let row = try self.mirror.item(id), try self.mirror.isLive(id) else { return nil }
          if row.contentV == content {
            try self.outbox.setBase(of: id, to: content)
            return .item(row, fetch: false)
          }
          let isSame = try !new.isFromTrash && self.outbox.base(of: id) == content
          return isSame ? .item(row, fetch: true) : nil
        }
        return try await self.write(row, file, savedAt: new.savedAt, in: new.parent, progress)
      }
      if let reply = try await made() { return reply }
      if new.mayExist, new.kind == .folder || new.file == nil || unwanted == .catalog {
        // The system has lost its state and offers what it finds. A folder is known by its name. A file without its
        // content came from the space or is nothing, and so is the file of a catalogue.
        let twin = try self.mirror.child(of: new.parent, onDisk: new.name)
        if let twin, (twin.kind == .folder) == (new.kind == .folder) { return .item(twin, fetch: false) }
        if new.kind == .file { return .removed }
      }
      // An older Soty laid the catalogue here without its ending.
      if new.mayExist, let file = new.file, let id = CatalogFile.id(in: file), let twin = try self.mirror.item(id),
        twin.kind == .catalog, try self.mirror.isLive(id),
        try self.mirror.child(of: new.parent, onDisk: new.name)?.kind != .file
      {
        return .item(twin, fetch: false)
      }
      // The space has never had its content, and this disk has not either.
      if new.kind == .file, new.file == nil { throw Trouble.refused(nil) }
      guard new.kind == .file, let file = new.file else {
        // Asked anew, it is the same wish, whatever the folder is called by now, or there would be two.
        var intent = new.isAnew ? try self.outbox.intent(key) : nil
        if intent == nil {
          // The space would give the one that is about to go.
          guard try await self.waitForPlace(key, in: new.parent, named: new.name) else { throw Trouble.waits }
          intent = try self.outbox.newFolder(
            new.template, in: new.parent, named: new.name, epoch: epoch, now: self.world.clock())
        }
        guard let intent else { throw Trouble.waits }
        self.bears(.folder(ItemName.key(new.name), but: new.old))
        let row = try await self.finish(try await self.deliver(intent), of: intent)
        return .item(row, fetch: false)
      }
      try self.outbox.takesPlace(
        key, in: new.parent, named: ItemName.forServer(new.name), now: self.world.clock())
      let content = try await self.finished(file, of: new.template, in: new.parent, named: new.name)
      try await self.waitForPlace(key, in: new.parent, named: new.name)
      // Another call about this file may have ended while this one was reading it.
      if let reply = try await made() { return reply }
      let intent = try self.outbox.newFile(
        new.template, in: new.parent, named: new.name, content: content, savedAt: WallClock.text(new.savedAt),
        mayAlreadyExist: new.mayExist || new.isAnew, epoch: epoch, now: self.world.clock())
      self.bears(.file(content.id, but: new.old))
      let change = try await self.deliver(intent, Cargo(file: file, content: content), progress)
      let row = try await self.finish(change, of: intent, content: content)
      return .item(row, fetch: row.contentV != content.id)
    }
  }

  // Changed ----------------------------------------------------------------------------------------

  func modify(_ asked: Edit, progress: @escaping (Int64) -> Void = { _ in }) async throws -> Reply {
    var edit = asked
    edit.parent = try asked.parent.map { try outbox.heir(of: $0, mirror) }
    edit.home.parent = try outbox.heir(of: asked.home.parent, mirror)
    var isBack = edit.isFromTrash
    return try await answer(
      edit.id, edit.home.name, lost: { [edit] in try await self.lost(edit, isBack: isBack, progress) }
    ) { [edit] in
      var edit = edit
      if let reply = try await self.staysInTrash(edit) { return reply }
      if let parent = edit.parent { try self.take(edit.id, to: parent) }
      _ = try await self.epoch()
      if let parent = edit.parent, try self.mirror.item(edit.id) != nil { edit.parent = try await self.landing(parent) }
      if edit.file != nil { try self.outbox.look(again: edit.id) }
      guard var row = try await self.known(edit.id) else { throw Ending.gone }
      var isPutBack = edit.parent != nil
      if edit.file != nil, !isPutBack, try !self.mirror.isLive(row.id) {
        let isLeft = try self.isLeftBehind(row.id)
        // It is on its way out of the trash with its folder, and goes to the space when that is there.
        if isLeft, try self.isTaken(row.id) { throw Trouble.waits }
        // Somebody else has thrown it away, and what the space has refused before is here only: a new file, as if it had
        // been erased. Asked again, it is that one and not one more. What is under way already has a number of its own.
        if try isLeft && self.outbox.intent("content:\(row.id)") == nil || self.outbox.created("lost:\(row.id)") != nil {
          throw Ending.gone
        }
      }
      // Into the same folder under another name, while the deletion is on its way: the system tells only of the name.
      if !isPutBack, edit.name != nil, try self.deletions.entries().values.contains(where: { $0.contains(row.id) }) {
        isPutBack = await self.isInPlace(row.id)
      }
      if isPutBack {
        // ⌘Z, and the server may not have heard of the deletion at all.
        try self.deletions.returned([row.id])
        try self.outbox.undone(row.id)
        if row.state == .active, try self.outbox.mayBeGone(row.id) {
          try await self.journal.catchUp()
          row = try self.mirror.item(row.id) ?? row
        }
        // Also what the person takes out of a folder that lies in the trash: by itself it was never thrown away.
        if try row.state == .trashed || !self.mirror.isLive(row.id) {
          isBack = true
          row = try await self.restore(row)
        }
      } else if edit.file == nil, try row.state == .trashed || self.isBesideItsFolder(row.id) {
        // The system gives files in its trash names of its own. What somebody else has thrown away goes from here.
        return try self.shown(row.id).map { .item($0, fetch: false) } ?? .noSuchItem
      }

      var fetch = false
      // It was refused before the file went to the trash, and the system does not hand it over again.
      let there = try edit.file == nil && self.outbox.isBehind(row.id) ? await self.world.place(row.id) : nil
      let isOpened = there?.startAccessingSecurityScopedResource() ?? false
      defer { if isOpened { there?.stopAccessingSecurityScopedResource() } }
      // The file has to leave its folder in the space too, whatever is wrong with its content: that folder may be on
      // its way to the trash, and would take the file along.
      var refused: Error?
      if let file = edit.file ?? there.flatMap({ self.world.isHere($0) ? $0 : nil }), row.kind == .file {
        if let base = edit.base, try self.outbox.base(of: row.id) != base {
          try self.outbox.setBase(of: row.id, to: nil)
        }
        let parent = edit.parent ?? (edit.home.parent.isEmpty ? row.parentId ?? "" : edit.home.parent)
        do {
          let reply = try await self.write(row, file, savedAt: edit.savedAt, in: parent, progress)
          guard case .item(let now, let other) = reply, now.id == row.id else { return reply }
          (row, fetch) = (now, other)
        } catch let error where (edit.parent != nil || edit.file == nil) && Self.isAboutContent(error) {
          refused = error
        }
      }

      // A catalogue goes with its video and not by itself.
      let parent = row.kind == .catalog ? nil : edit.parent
      let name = edit.name.map { ItemName.forServer(row.kind == .catalog ? CatalogFile.inSoty($0) : $0) }
      if parent != nil && parent != row.parentId || name != nil && name != row.name {
        let place = (parent: parent ?? row.parentId ?? "", name: name ?? row.name)
        try self.outbox.takesPlace(row.id, in: place.parent, named: place.name, now: self.world.clock())
        try await self.waitForPlace(row.id, in: place.parent, named: place.name)
      }
      let epoch = try await self.epoch()
      if let intent = try self.outbox.change(row, name: name, parent: parent, epoch: epoch, now: self.world.clock()) {
        do {
          row = try await self.finish(try await self.deliver(intent), of: intent)
          try self.outbox.landed(row.id, as: row.id)
          try self.tellOfReplaced()
        } catch Ending.takeItem {
          // Somebody was faster, and theirs stays.
          try await self.journal.catchUp()
          guard let theirs = try self.mirror.item(row.id) else { return .noSuchItem }
          row = theirs
        }
      }
      // It lies there now, whatever is wrong with its content. When somebody else has put it elsewhere, the system does
      // not hear of that with an error, and the folder is still held.
      if edit.parent != nil, refused == nil || edit.file == nil || row.parentId == edit.parent {
        try self.outbox.land(taken: row.id)
      }
      if let refused {
        // The system would take the place for what was refused, and find that it is as it should be.
        guard edit.file == nil else { throw refused }
        _ = try self.explain(refused, at: row.id, row.name)
      }
      if try self.mirror.isLive(row.id) { try self.arrived(row.id) }
      return .item(row, fetch: fetch)
    }
  }
  /// What is laid into a folder in the trash of this Mac is thrown away, wherever it was before and however often the
  /// system asks. Only what has lain in that trash all the while and is on no way out of it stays as it is: in the space
  /// it lies where it lay. nil: the folder is out of there, or Soty has erased the thing and the system says nothing of
  /// the folder for a whole second: rather than wait for a busy system for ever it goes there anew.
  private func staysInTrash(_ edit: Edit) async throws -> Reply? {
    guard let parent = edit.parent, try isInTrash(parent) else { return nil }
    let place = try await place(of: parent)
    if try place == nil && mirror.item(edit.id) != nil { throw Trouble.waits }
    if place == nil || Self.isOutside(place) { return nil }
    if try edit.file == nil && isInTrash(edit.id) && !mirror.isLive(edit.id) && !isOnItsWayOut(edit.id) {
      guard let row = try shown(edit.id) else { throw Trouble.waits }
      return .item(row, fetch: false)
    }
    var thrown = edit
    (thrown.parent, thrown.name) = (nil, nil)
    return try await bin(thrown)
  }
  /// The space was asked for it or has made it anew, and may have it in a folder that lives, whatever this Mac knows.
  private func isOnItsWayOut(_ id: String) throws -> Bool {
    let anew = "lost:\(id)"
    // Or with a folder above it.
    return try road(id).contains { try outbox.restoring($0) != nil } || outbox.created(anew) != nil
      || outbox.intent(Outbox.creation(anew)) != nil
  }
  /// Nothing is wrong with the file but what is in it, and the server is there.
  private static func isAboutContent(_ error: Error) -> Bool {
    switch error {
    case is ContentId.Failure: return true
    case let trouble as Trouble:
      switch trouble {
      case .room, .refused, .unfinished: return true
      case .unreachable, .rests, .signIn, .waits: return false
      }
    default: return false
    }
  }

  /// The space has erased it. What the person has written, or has taken out of the trash, is on this disk only: it
  /// goes to the space as a new file, and as long as that has not happened the system never hears that there is no
  /// such file, for it would take it away.
  private func lost(
    _ edit: Edit, isBack: Bool, _ progress: @escaping (Int64) -> Void
  ) async throws -> Reply {
    let template = "lost:\(edit.id)"
    if edit.isFolder, let new = try outbox.created(template) {
      // What lies in it was here first, or the system has not heard the answer. Meanwhile the person may have moved it.
      _ = try await renew(edit.id, in: edit.home.parent, named: edit.home.name)
      var again = edit
      again.id = new
      if let parent = edit.parent { again.parent = try await landing(parent) }
      return try await modify(again, progress: progress)
    }
    let isLeft = try isInBin(edit.id)
    if edit.file == nil, edit.parent == nil, isLeft || isBack {
      // The system gives files in its trash names of its own.
      guard let row = try outbox.inBin(edit.id) else { throw Trouble.waits }
      return .item(row, fetch: false)
    }
    let isBegun = try outbox.created(template) != nil || outbox.intent(Outbox.creation(template)) != nil
    guard try edit.file != nil || isLeft || isBack || isBegun || isLeftBehind(edit.id) || isHeld(edit) else {
      return .noSuchItem
    }
    if !edit.isFolder { bears(.anew(edit.id)) }
    let parent = try await landing(edit.parent ?? edit.home.parent)
    let name = edit.name ?? edit.home.name
    if edit.isFolder {
      let (id, isFirst) = try await renew(edit.id, in: parent, named: name)
      guard let row = try mirror.item(id) else { throw Trouble.waits }
      var again = edit
      if ItemName.key(row.name) != ItemName.key(name) || row.parentId != parent, try mirror.isLive(parent) {
        // It was asked for before, and nobody has heard the answer.
        (again.parent, again.name) = (parent, name)
      } else if isFirst {
        return .item(row, fetch: false)
      }
      // Or what lies in it was here just now, and brought it back as it was called before.
      return try await lost(again, isBack: isBack, progress)
    }
    let there = await edit.file == nil ? world.place(edit.id) : nil
    let isOpened = there?.startAccessingSecurityScopedResource() ?? false
    defer { if isOpened { there?.stopAccessingSecurityScopedResource() } }
    let file = edit.file ?? there.flatMap { world.isHere($0) ? $0 : nil }
    let new = Newcomer(
      template: template, parent: parent, name: name, kind: .file, file: file, savedAt: edit.savedAt,
      isFromTrash: edit.isFromTrash)
    let reply: Reply
    if file == nil, try outbox.created(template) == nil, let erased = try erased(edit.id) {
      reply = try await bringBack(erased, as: new)
    } else {
      // Nobody has its content any more.
      guard file != nil || isBegun else {
        // Or the system is busy, and it is looked for still.
        throw try there == nil && isSought(edit.id) ? Trouble.waits : .refused("GONE")
      }
      reply = try await create(new, progress: progress)
    }
    if case .item = reply {
      try outbox.unbin(edit.id)
      // It may have lain in a folder that is in the trash still. Under the old number there is nothing any more, and
      // what was written last has gone with the new one.
      try forget(copy: edit.id)
      try outbox.catchesUp(edit.id)
    }
    return reply
  }

  /// A folder with last copies in it, or one that lay in a folder which has gone to the space anew. Or a file that the
  /// person has taken out of the trash before anybody has found it.
  private func isHeld(_ edit: Edit) throws -> Bool {
    guard edit.isFolder else { return try outbox.taken(edit.id) != nil }
    return try notGone().contains(edit.id)
      || road(edit.id).dropFirst().contains { try outbox.heir(of: $0, mirror) != $0 }
  }
  /// It lay in the trash of this Mac, by itself or with the folder above it. What somebody else has erased meanwhile is
  /// on this disk too, and nobody here has asked for that one.
  private func wasThrownAway(_ folder: String) throws -> Bool {
    try notGone().contains(folder)
      || road(folder).contains { try outbox.nameInBin($0) != nil || outbox.heir(of: $0, mirror) != $0 }
  }
  /// The system does not say it while it is busy.
  private func place(of folder: String) async throws -> URL? {
    for _ in 0..<Self.askings {
      if let place = await world.place(folder) { return place }
      try await world.sleep(Self.look)
    }
    return await world.place(folder)
  }
  private static let askings = 4
  /// The folder that something is to lie in. Soty may have erased it while it lay in the trash of this Mac, and here it
  /// is back: then it goes to the space anew, whoever is first, the folder or what lies in it.
  private func landing(_ folder: String, beneath: Set<String> = []) async throws -> String {
    let id = try outbox.heir(of: folder, mirror)
    guard try mirror.item(id) == nil, !beneath.contains(id), try wasThrownAway(id), let place = try await place(of: id),
      Self.isOutside(place)
    else { return id }
    // The disk knows where the person has put it, and the space only where it was.
    let around = await world.holder(place.deletingLastPathComponent())
    guard let above = try around ?? road(id).dropFirst().first else { return id }
    let parent = try await landing(above, beneath: beneath.union([id]))
    return try await renew(id, in: parent, named: place.lastPathComponent).id
  }
  /// Such a folder gets a number of its own, and what lay in it finds it by the old one. Several files of one folder
  /// come at once, and all wait for the same answer.
  private func renew(
    _ id: String, in parent: String, named name: String
  ) async throws -> (id: String, isFirst: Bool) {
    let (task, isFirst) = renewals.withLock { all in
      if let task = all[id] { return (task, false) }
      let task = Task {
        defer { self.renewals.withLock { $0[id] = nil } }
        return try await self.renewed(id, in: parent, named: name)
      }
      all[id] = task
      return (task, true)
    }
    return (try await task.value, isFirst)
  }
  private func renewed(_ id: String, in parent: String, named name: String) async throws -> String {
    let template = "lost:\(id)"
    let key = Outbox.creation(template)
    var new = try outbox.created(template)
    if new == nil, try outbox.intent(key) == nil {
      // Before the space has it: from then on, what nobody finds for long is given up.
      try looksAnew(in: id)
      // Thrown away again before this has begun, and that has had its answer. Nobody would throw away what is made now.
      if let place = await world.place(id), !Self.isOutside(place) { throw Trouble.waits }
      try await journal.catchUp()
      // Somebody has made one there meanwhile, and nobody needs two.
      if let twin = try mirror.child(of: parent, named: ItemName.forServer(name)), twin.kind == .folder,
        try mirror.isLive(twin.id), try !deletions.isOnItsWay(twin.id, now: world.clock())
      {
        try outbox.done(key, asGuestIn: twin.id, now: world.clock())
        new = twin.id
      }
    }
    if new == nil {
      let reply = try await create(
        Newcomer(template: template, parent: parent, name: name, kind: .folder, savedAt: world.clock()))
      switch reply {
      case .item(let row, _): new = row.id
      case .trouble(let trouble): throw trouble
      default: throw Trouble.refused(nil)
      }
    }
    guard let new else { throw Trouble.waits }
    if try outbox.folder(of: id) != new {
      // It leaves the trash, and then nothing else would say that these are the last ones.
      try await keepLastCopies(leaving: id)
      try outbox.follow(id, to: road(new))
    }
    return new
  }

  /// The number of a folder or a file that has gone to the space anew. The system may not have heard of that, and asks
  /// under the old one. Somebody else may only have thrown the old one away, and what was written last is a new file.
  private func successor(of id: String) async throws -> String? {
    let anew = "lost:\(id)"
    guard try !mirror.isLive(id) else { return nil }
    if let task = renewals.withLock({ $0[id] }) { _ = try? await task.value }
    let key = Outbox.creation(anew)
    if let intent = try outbox.intent(key), intent.route == .folder {
      // Nobody has heard how that ended, and the space may have it.
      do {
        _ = try await renew(id, in: intent.asksFor("parent") ?? "", named: intent.asksFor("name") ?? "")
      } catch Trouble.refused {
        try outbox.close(key)
      }
    } else if let intent = try outbox.intent(key), intent.route == .upload {
      // It is being sent this moment.
      if sending.withLock({ $0[key] }) != nil { throw Trouble.waits }
      // Without its content: the space has the file by now, or never gets it.
      do {
        _ = try await finish(try await deliver(intent), of: intent)
      } catch Trouble.refused, Trouble.room, Ending.gone {
        try outbox.close(key)
      }
    }
    return try outbox.created(anew).map { try outbox.heir(of: $0, mirror, isOwn: true) }
  }

  /// The row of a file in the trash of this Mac whose content only the space can have still, for a day after it was
  /// erased there. What the space has refused it never had, and an older version in its place would look like the last.
  private func erased(_ id: String) throws -> (row: SpaceItem, content: FileContent)? {
    guard let row = try outbox.inBin(id), let version = row.contentV, let size = row.size, try !outbox.isBehind(id)
    else { return nil }
    return (row, FileContent(id: version, size: size))
  }
  /// The person has taken it out of the trash, and its content is not on this disk. The space lays it where it is now
  /// without a byte from here, and it is loaded like any other file.
  private func bringBack(_ erased: (row: SpaceItem, content: FileContent), as new: Newcomer) async throws -> Reply {
    let epoch = try await self.epoch()
    try await waitForPlace(Outbox.creation(new.template), in: new.parent, named: new.name)
    let intent = try outbox.newFile(
      new.template, in: new.parent, named: new.name, content: erased.content, savedAt: WallClock.text(new.savedAt),
      epoch: epoch, now: world.clock())
    bears(.file(erased.content.id, but: new.old))
    do {
      return .item(try await finish(try await deliver(intent), of: intent), fetch: false)
    } catch Ending.gone {
      // The day is over. The system asks about it again and again, and the space is not to be asked each time.
      var row = erased.row
      if let name = try outbox.nameInBin(row.id) {
        row.size = nil
        try outbox.bin(row, as: name)
      }
      // The room that the space keeps for its parts.
      _ = try? await courier.letGo()
      throw Trouble.refused("GONE")
    }
  }

  /// It went into the trash of the Mac, perhaps before what was written last had left. That goes first, or the trash
  /// of Soty would have the file without it.
  func bin(_ edit: Edit, progress: @escaping (Int64) -> Void = { _ in }) async throws -> Reply {
    var base = edit.base
    if edit.file != nil { try outbox.look(again: edit.id) }
    if edit.file != nil, try mirror.isLive(edit.id) {
      let reply = try await modify(edit, progress: progress)
      switch reply {
      case .item(let row, let isOther) where row.id == edit.id:
        // The content of somebody else is not what the person threw away.
        if !isOther { base = row.contentV }
      // The space does not take it, and the trash of this Mac has it: that is no reason to keep the file for all.
      case .trouble(.room), .trouble(.refused): try outbox.fallsBehind(edit.id)
      default: return reply
      }
    } else if edit.file != nil {
      // It left the space, alone or with its folder, before this could: nobody else has what was written last.
      try outbox.fallsBehind(edit.id)
    }
    return try await remove(edit.id, named: edit.home.name, .trash, base: base)
  }
  /// It is in the folder, and what was written last is not in the space: the system has to hear that its content is not
  /// sent yet, or it would never hand it over again and could take it from this disk.
  func owesContent(_ reply: Reply) throws -> Bool {
    switch reply {
    case .item(let row, fetch: false), .back(let row, _): return try row.state == .active && outbox.isBehind(row.id)
    default: return false
    }
  }
  /// It came back without the system asking about it, out of the trash of Soty for one, and what was written last is
  /// here only. The system has to hand it over once more.
  func owed() throws -> Set<String> {
    // What was taken out of the trash the system hands over by itself, as long as the space has it there.
    let left = try leftBehind().filter { try mirror.item($0) == nil || outbox.isBehind($0) && !isTaken($0) }
    let owed = Set(try outbox.behind().filter(mirror.isLive)).union(left)
    return owed.isEmpty ? [] : owed.subtracting(try leaving())
  }

  private func write(
    _ row: SpaceItem, _ file: URL, savedAt: Date, in parent: String, _ progress: @escaping (Int64) -> Void
  ) async throws -> Reply {
    let base = try outbox.base(of: row.id)
    func known() throws -> (content: String?, isLive: Bool) {
      (try mirror.item(row.id)?.contentV, try mirror.isLive(row.id))
    }
    let before = try known()
    let content = try await finished(file, of: row.id)
    // What somebody else has written came here while this was being read, and this was not made from that. The system
    // asks again by itself, for nothing would ring for this file.
    guard try outbox.base(of: row.id) == base else { throw ContentId.Failure.fileChanged }
    // The answer to this very content was lost, or a program has saved the same bytes.
    if row.state == .active, row.contentV == content.id {
      // Somebody may have written into it or thrown it away while this was being read, and the system has heard that
      // before this answer.
      guard try known() == before else { throw ContentId.Failure.fileChanged }
      try outbox.setBase(of: row.id, to: content.id)
      return .item(row, fetch: false)
    }
    // Nothing was written here since the server gave or took this content. The new one is of somebody else.
    if row.state == .active, try outbox.base(of: row.id) == content.id { return .item(row, fetch: true) }
    let intent = try outbox.newVersion(
      of: row, in: parent, content: content, savedAt: WallClock.text(savedAt), epoch: try await epoch(),
      now: world.clock())
    bears(.file(content.id, but: row.id))
    let change = try await deliver(intent, Cargo(file: file, content: content), progress)
    let now = try await finish(change, of: intent, content: content)
    let isOurs = now.contentV == content.id
    if case .item(let copy)? = change.conflict, try !mirror.isLive(row.id), try !isInTrash(row.id) {
      // Somebody else has thrown it away, and what was written is a file of its own. It lies here as that one.
      try outbox.done(Outbox.creation("lost:\(row.id)"), item: copy.id, now: world.clock())
      try outbox.setBase(of: copy.id, to: content.id)
      try forget(copy: row.id)
      try outbox.catchesUp(row.id)
      return .item(copy, fetch: false)
    }
    // Until the content of somebody else has come, nobody knows what the next change on this disk is made from.
    if !isOurs {
      try outbox.setBase(of: row.id, to: nil)
      // What was written lies beside it. Handed over once more, it would lie there twice.
      try outbox.catchesUp(row.id)
    }
    if case .item(let copy)? = change.conflict {
      let catalogs = try mirror.holders(of: row.id).map(\.title)
      if !catalogs.isEmpty {
        try board.add(
          .replaced,
          .init(item: row.id, name: now.name, reason: .inUse(catalogs), newItem: copy.id, newName: copy.name))
      }
    }
    return .item(now, fetch: !isOurs)
  }

  // Deleted ----------------------------------------------------------------------------------------

  /// Nothing goes to the server from here. The system holds at most some twenty calls at once, so whether a file is
  /// one of five or one of five hundred can only be seen after every call has had its answer.
  ///
  /// `fromTrash`: it lay in the trash of this Mac before, whatever has become of it in the space since.
  func remove(
    _ id: String, named name: String, _ how: Removal, base: String?, fromTrash: Bool = false
  ) async throws -> Reply {
    // The version of a file is one of the old number. The new one has another, and would come back for that.
    let ofHeir = base.flatMap(SpaceItem.Kind.init) == nil ? nil : base
    return try await answer(id, name) {
      // With all that was written into it.
      if fromTrash || how == .erase {
        try self.outbox.catchesUp(id)
        // First: once the folder is out of the trash, its files would pass for such as were left behind.
        try await self.forgetCopies(in: id)
        // Out of the trash of this Mac too, should it have been there.
        try self.outbox.unbin(id)
      }
      // It lies in the trash once more, and no longer where it was taken.
      try self.outbox.leave(taken: id)
      if fromTrash {
        // In Soty it has its day. Were it brought back there meanwhile, the journal brings it here again.
        try self.forget(copy: id)
        try self.outbox.close("restore:\(id)")
        // It had gone to the space anew before, and nobody has heard the answer. Nobody wants that one either.
        // The one it has gone into is not theirs: there may be more in it than they have seen.
        // Nor is one that lies here by itself what lay in the trash.
        guard let new = try await self.successor(of: id), try !self.outbox.isGuest(new), try await !self.liesAlone(new)
        else { return .removed }
        return try await self.remove(new, named: name, .erase, base: ofHeir)
      }
      _ = try await self.epoch()
      // It was taken out a moment ago, and the answer to that was lost: the space may have it back already.
      if let restoring = try self.outbox.restoring(id) {
        try await self.journal.catchUp()
        try self.outbox.close(restoring.key)
      }
      if let new = try await self.successor(of: id) {
        // The person does not know yet that it has gone into the folder of somebody else, and that one stays. They see
        // it in the place of theirs, and may throw it away then.
        let isGuest = try self.outbox.isGuest(new)
        if isGuest, let row = try self.mirror.item(new), row.kind == .folder, try self.mirror.isLive(new) {
          return .back(row, how.comesBack)
        }
        // One that lies here by itself is not what they have thrown away.
        if !isGuest, try await !self.liesAlone(new) {
          // What was written last lies in the trash of this Mac only, and from now on under this number.
          if try self.outbox.isBehind(id) {
            try self.outbox.fallsBehind(new)
            try self.outbox.catchesUp(id)
          }
          return try await self.remove(new, named: name, how, base: ofHeir)
        }
      }
      guard let row = try self.mirror.item(id) else {
        try self.outbox.forget(vanished: id)
        // Soty has erased it meanwhile. In the trash of this Mac it stays until the person empties that. Nobody may know
        // more of it than the system says.
        if how == .trash {
          let kind = base.flatMap(SpaceItem.Kind.init)
          let name = kind == .catalog ? CatalogFile.inSoty(name) : name
          let thrown = try self.outbox.inBin(id) ?? self.lies(
            self.outbox.kept(id) ?? .init(
              id: id, kind: kind ?? .file, name: name, title: name, state: .trashed, contentV: kind == nil ? base : nil,
              metaV: 0, seq: 0), as: name)
          try await self.keepLastCopies(of: id)
          return .item(thrown, fetch: false)
        }
        try self.forget(copy: id)
        return .removed
      }
      if try row.state == .trashed || !self.mirror.isLive(id) {
        try self.outbox.forget(vanished: id)
        if how == .erase || row.state == .active && row.kind == .catalog {
          try self.forget(copy: id)
          return .removed
        }
        // Its folder is on its way out of the trash, and would bring it back to everybody.
        let isComingBack = try self.road(id).dropFirst().contains {
          try self.outbox.restoring($0) != nil || self.outbox.taken($0) != nil && !self.isInTrash($0)
        }
        if row.state == .active && isComingBack {
          return .trouble(.waits)
        }
        // Its folder went, before it or after it: the space knows only of the folder, and here it lies by itself.
        let known = row.state == .active ? try self.outbox.inBin(id) : nil
        let thrown = try known ?? self.lies(row, as: name)
        try await self.keepLastCopies(of: id)
        return .item(thrown, fetch: false)
      }
      if row.kind == .catalog {
        try self.board.add(.returned, .init(item: id, name: row.name, reason: .catalog))
        return .back(row, how.comesBack)
      }
      if try self.outbox.owed(id) != nil {
        try self.outbox.paid(id)
        return .back(row, how.comesBack)
      }
      let now = self.world.clock()
      try self.outbox.vanishes(row, now: now)
      // There it lies already. The space may take the deletion before the system asks again, and a file that is «gone»
      // in between leaves the trash of this Mac as well: ⌘Z would have nothing to bring back.
      if how == .trash { _ = try self.lies(row, as: name) }
      let version = try row.kind == .file ? self.outbox.base(of: id) ?? base : nil
      try self.deletions.add([Vanished(id: id, seen: try self.mirror.told, baseContentV: version)], now: now)
      try self.wakes(now.addingTimeInterval(Deletions.quiet))
      return .trouble(.waits)
    }
  }

  /// By itself in the trash of this Mac, whatever has become of its folder.
  private func lies(_ row: SpaceItem, as name: String) throws -> SpaceItem {
    var thrown = row
    thrown.state = .trashed
    try outbox.bin(thrown, as: name)
    return thrown
  }

  struct Settled: Equatable {
    /// Something has been decided: the system is to ask again.
    var isNews = false
    /// When to come back.
    var again: Date?
  }

  /// Decides about everything that has vanished. After a deletion, at the start and whenever the app has an answer
  /// of the person.
  func settle() async throws -> Settled {
    try await settling.pass {
      // Whoever told the system to wait may have been killed before it could say that it is over, and a list that
      // cannot be read names nobody. So a new process always says it once.
      var settled = Settled(isNews: !self.hasSettled)
      self.hasSettled = true
      try await self.takeBackWhatIsInPlace()
      let now = self.world.clock()
      func later(_ date: Date) {
        if date < .distantFuture { settled.again = min(settled.again ?? date, date) }
      }
      for var file in try self.outbox.unfinished() {
        let place = await self.place(of: file.item, in: file.parent, named: file.name)
        // It may have gone up while the disk was asked, and what is written back then would wait for ever.
        guard try self.outbox.unfinished().contains(file) else { continue }
        guard let place, let look = Stillness.Look(place), self.world.isHere(place) else {
          // It is not there any more, or under another name: the system knows. And it lets go only of a content that
          // the space has.
          try self.outbox.unwatch(file.item)
          try self.stillOpen(file, false)
          settled.isNews = true
          continue
        }
        file.see(look, at: now)
        if file.next <= now {
          (file.rings, file.rung) = (file.rings + 1, now)
          settled.isNews = true
        }
        try self.outbox.watch(file)
        try self.stillOpen(file, file.isForgotten(at: now))
        later(file.next)
      }
      /// The groups that wait for a file.
      var held: Set<String> = []
      /// `looked`: the system has just said of these that they are not here. nil: nothing is sent.
      func decide(_ looked: Set<String>?, now: Date) async throws -> Bool {
        var isToSend = false
        for (group, _) in try self.deletions.decide(now: now) {
          // One that was sent before it may have become a question, and taken this one in.
          switch try self.deletions.stages(now: now)[group] {
          case nil, .ask: break
          case .wait: later(now.addingTimeInterval(Deletions.quiet))
          case .unreadable:
            // Nobody knows what was in it. The system asks about each again, and they are counted anew.
            try self.deletions.finish(group, now: now)
            settled.isNews = true
          case .putBack(let ids, let gone):
            let reason: Reason = try self.mirror.mayDelete ? .person : .noRight
            for id in ids { try self.comesBack(id, reason) }
            settled.isNews = settled.isNews || !ids.isEmpty
            if gone.isEmpty {
              try self.deletions.finish(group, now: now)
              continue
            }
            // Said once: a later deletion of the same file is a new one.
            try self.deletions.returned(Set(ids))
            guard looked != nil else {
              isToSend = true
              continue
            }
            if let date = try await self.bringBack(gone) {
              later(date)
            } else {
              try self.deletions.finish(group, now: self.world.clock())
              settled.isNews = true
            }
          case .send:
            // Before the look, which may take minutes, and once more after it.
            if try await self.hasTakenOut(of: group) {
              held.insert(group)
              later(self.world.clock().addingTimeInterval(60))
              continue
            }
            guard let looked else {
              isToSend = true
              continue
            }
            // The look may have taken minutes, and so may the group before this one.
            try await self.takeBackWhatIsInPlace(of: group)
            // Deleted, or answered about, during the look.
            guard case .send(let request)? = try self.deletions.stages(now: now)[group],
              try looked.isSuperset(of: self.deletions.entries()[group] ?? [])
            else {
              later(now)
              continue
            }
            if let date = try await self.throwAway(group, request) { later(date) } else { settled.isNews = true }
          }
        }
        return isToSend
      }
      do {
        // What the person has put back returns without a connection too. What is to be deleted is looked at with the
        // rights and the catalogues of this minute.
        let wanted = try self.outbox.wantedBack()
        if try await decide(nil, now: now) || !wanted.isEmpty {
          try await self.journal.catchUp()
          let looked = try await self.takeBackWhatWouldGo(now, but: held)
          _ = try await decide(looked, now: self.world.clock())
          if let date = try await self.bringBack(wanted) { later(date) } else if !wanted.isEmpty { settled.isNews = true }
          try self.show(.good)
        }
      } catch {
        try self.failed(error)
        try self.outbox.waited(try self.deletions.entries().values.flatMap { $0 })
        later(now.addingTimeInterval(60))
      }
      try self.outbox.closeTrash(but: Array(self.deletions.entries().keys))
      try self.outbox.sweep(now: self.world.clock())
      try self.show(nil)
      let again = settled.again?.timeIntervalSince1970
      try self.board.change { $0.wake = again }
      let told = try self.outbox.pins()
      do {
        try await self.keepLastCopies()
        if let next = self.nextLook { later(next) }
      } catch {
        // What was decided above is written down, and the system still has to hear of it.
        later(self.world.clock().addingTimeInterval(60))
      }
      if try self.outbox.pins() != told { settled.isNews = true }
      return settled
    }
  }
  private func forget(copy id: String) throws {
    if try isLeftBehind(id) { try letGo(above: id) }
    try outbox.forget(copy: id)
    try outbox.said(id)
  }
  func wakes(_ date: Date) throws {
    let at = date.timeIntervalSince1970
    try board.change { $0.wake = min($0.wake ?? at, at) }
  }

  /// nil: it is decided. A date: not yet.
  private func throwAway(_ group: String, _ request: TrashRequest) async throws -> Date? {
    var ids = try deletions.entries()[group] ?? []
    // Before the first answer: afterwards nobody can say how many files a folder had.
    let known = try deletions.gone(before: group).first { $0.group == group }?.files
    let party = Deletions.Gone(
      group: group, at: world.clock().timeIntervalSince1970, all: 0,
      files: try known ?? mirror.files(ofEach: mirror.tops(of: ids)))
    var why: [String: Reason] = [:]
    for (n, whole) in request.parts.enumerated() {
      var part = whole
      if n > 0 {
        try await takeBackWhatIsInPlace(of: group, mirror.inside(Set(whole.items.map(\.id))))
        ids = try deletions.entries()[group] ?? []
        part = whole.only(Set(ids))
        if part.items.isEmpty { continue }
      }
      let intent = try outbox.trash(part, part: n, now: world.clock())
      var refused: [RefusedRow]
      switch try await courier.send(intent) {
      case .done(let change):
        refused = change.refused ?? []
        try await journal.absorb(change)
        try tellOfUses(change.usedIn ?? [], party)
        try outbox.close(intent.key)
      case .closed(.askPerson, let refusal?):
        // The number of the server is about the files of this minute.
        try await journal.catchUp()
        try deletions.serverAsks(group, refusal, now: world.clock())
        return .distantFuture
      case .closed(_, let refusal):
        refused = refusal?.refused ?? []
        try await journal.catchUp()
        for item in part.items { why[item.id] = Reason(refusal?.code) }
      case .told(let code, let again):
        if let id = ids.first, code != nil || again == nil {
          // The person must not wonder why nothing goes.
          try trouble(at: id, mirror.item(id)?.name ?? "", code ?? "UNKNOWN")
        }
        return try wait(for: ids, until: again ?? world.clock().addingTimeInterval(Outbox.hour))
      case .later(let date), .rests(let date): return try wait(for: ids, until: date)
      case .stopped(let refusal): throw refusal ?? Refusal.unauthorized
      }
      for row in refused { why[row.id] = Reason(row.error, row.catalogs?.map(\.name) ?? []) }
    }
    for id in ids {
      if try mirror.isLive(id) {
        // What lay in a folder that was named is refused with it.
        try comesBack(id, try above(id).lazy.compactMap { why[$0] }.first ?? .kept)
      } else {
        try outbox.forget(vanished: id)
        try outbox.close("content:\(id)")
        try outbox.close("update:\(id)")
      }
    }
    try deletions.finish(group, now: world.clock())
    return nil
  }
  /// The row and every folder it lies in, from the inside out.
  func above(_ id: String) throws -> [String] {
    var places = [id]
    while places.count < Mirror.deepest, let next = try mirror.item(places.last!)?.parentId { places.append(next) }
    return places
  }
  /// One entry for a file, also when both a launch and a task had it.
  private func tellOfUses(_ uses: [Use], _ party: Deletions.Gone) throws {
    var used: [String: (launches: [String], tasks: [String])] = [:]
    for use in uses {
      for item in use.items {
        switch use.kind {
        case "launch": used[item, default: ([], [])].launches.append(use.name ?? "")
        case "task": used[item, default: ([], [])].tasks.append(use.name ?? "")
        default: break
        }
      }
    }
    // The notice may come after the process has ended, and its button is about all that went with the file.
    if !used.isEmpty { try outbox.remember(party) }
    for (item, names) in used.sorted(by: { $0.key < $1.key }) {
      guard let row = try mirror.item(item) else { continue }
      try board.add(
        .launched,
        .init(
          item: item, name: row.name, reason: .launched(names.launches), group: party.group,
          tasks: names.tasks.isEmpty ? nil : names.tasks))
    }
  }

  /// «Повернути» is about all that the question or the notice named, and it has left before. nil: it is over, also
  /// when the server did not give it back, and then the person hears how much lies in the trash of Soty.
  private func bringBack(_ gone: [Deletions.Gone]) async throws -> Date? {
    for one in gone {
      let intent = try outbox.restore(group: one.group, epoch: try await epoch(), now: world.clock())
      switch try await courier.send(intent) {
      case .done(let change): try await journal.absorb(change)
      case .closed, .told: try await journal.catchUp()
      case .later(let date), .rests(let date): return date
      case .stopped(let refusal): throw refusal ?? Refusal.unauthorized
      }
      try outbox.close(intent.key)
      var left = 0
      for (id, files) in one.files ?? [:] {
        if try mirror.item(id)?.state == .trashed { left += files }
      }
      let until = one.at + Self.trash
      try board.change { state in
        state.left.removeAll { $0.group == one.group }
        if left > 0 { state.left.append(.init(group: one.group, files: left, until: until)) }
      }
      try board.dismiss(party: one.group)
      try outbox.forget(party: one.group)
    }
    return nil
  }
  private func wait(for ids: [String], until date: Date) throws -> Date {
    try outbox.waited(ids)
    return date
  }

  private func comesBack(_ id: String, _ reason: Reason) throws {
    guard let row = try mirror.item(id), try mirror.isLive(id) else { return try outbox.forget(vanished: id) }
    try outbox.returns(id, reason)
    // The person has just decided it, or was told before that the catalogues of a folder stay.
    if reason == .person || row.kind == .folder && reason != .noRight { return }
    // A pair is told about when the new file has its place too.
    if case .inUse = reason, try outbox.hasNewcomer(id) { return try tellOfReplaced() }
    try board.add(.returned, .init(item: id, name: row.name, reason: reason))
  }

  private func tellOfReplaced() throws {
    for pair in try outbox.replaced() {
      guard let old = try mirror.item(pair.old), let new = try mirror.item(pair.new) else {
        try outbox.told(replaced: pair.old)
        continue
      }
      try board.add(
        .replaced,
        .init(
          item: old.id, name: old.name, reason: .inUse(pair.catalogs), newItem: new.id, newName: new.name,
          offline: pair.offline))
      try board.dismiss(.returned, item: old.id)
      try outbox.told(replaced: pair.old)
    }
  }

  /// ⌘Z before the server has heard anything: for the system nothing has happened then, and it says nothing.
  /// The system names the place of a file at once, and looks for one that is not there for most of a second: after
  /// 200 files the question came 2 min 24 s late (measured). So their folders are looked into first, and what is not
  /// under its name there is asked about by `takeBackWhatWouldGo`.
  private func takeBackWhatIsInPlace(of group: String? = nil, _ some: Set<String>? = nil) async throws {
    let entries = try deletions.entries()
    let vanished = Set(entries.values.flatMap { $0 })
    var folders: [String: URL?] = [:]
    /// The system is not asked about a folder that has vanished too: it would look for each of them as long.
    func place(_ id: String) async throws -> URL? {
      if let known = folders[id] { return known }
      // Two folders lie in each other here while the news of a move is still on its way.
      folders.updateValue(nil, forKey: id)
      var found: URL?
      if vanished.contains(id), let row = try mirror.item(id), let parent = row.parentId {
        if let above = try await place(parent), !Stillness.isGone(row.name, from: above) {
          let there = above.appendingPathComponent(row.name, isDirectory: true)
          // A new folder may have come into its place, under its name.
          if await world.holder(there) ?? id == id { found = there }
        }
      } else {
        found = await world.place(id)
      }
      folders.updateValue(found, forKey: id)
      return found
    }
    var there: [String] = []
    for id in group.map({ entries[$0] ?? [] }) ?? entries.values.flatMap({ $0 }) where some?.contains(id) ?? true {
      if let row = try mirror.item(id), let parent = row.parentId {
        let name = row.kind == .catalog ? CatalogFile.onDisk(row.name) : row.name
        guard let folder = try await place(parent), !Stillness.isGone(name, from: folder) else { continue }
      }
      there.append(id)
    }
    try await takeBack(there)
  }

  /// The last look before the server hears of it. The file may lie here under a name or in a folder that the server
  /// has not taken yet, or that the system has not heard of.
  private func takeBackWhatWouldGo(_ now: Date, but held: Set<String>) async throws -> Set<String> {
    let entries = try deletions.entries()
    var going: [String] = []
    for (group, stage) in try deletions.stages(now: now) where !held.contains(group) {
      if case .send = stage { going += entries[group] ?? [] }
    }
    // What was found may be deleted again before the look is over, and then nobody has looked for it since.
    return Set(going).subtracting(try await takeBack(going))
  }

  @discardableResult
  private func takeBack(_ ids: [String]) async throws -> Set<String> {
    var all: Set<String> = []
    for start in stride(from: 0, to: ids.count, by: Self.looks) {
      let back = await withTaskGroup(of: String?.self) { group in
        for id in ids[start..<min(start + Self.looks, ids.count)] {
          group.addTask { await self.isInPlace(id) ? id : nil }
        }
        return await group.reduce(into: Set<String>()) { if let id = $1 { $0.insert(id) } }
      }
      if back.isEmpty { continue }
      all.formUnion(back)
      // At once: who deletes it again during the rest of the look has deleted it anew.
      try deletions.returned(back)
      for id in back { try outbox.forget(vanished: id) }
    }
    return all
  }

  /// A file was taken out of a folder before that was deleted, and the space has not taken the move yet. It would go
  /// to the trash with the folder, for everybody.
  private func hasTakenOut(of group: String) async throws -> Bool {
    let named = Set(try deletions.entries()[group] ?? [])
    let inside = try mirror.inside(named).subtracting(named)
    if inside.isEmpty { return false }
    let touched = try outbox.changing().union(outbox.unfinished().map(\.item)).union(board.state().problems.map(\.item))
    for id in touched where inside.contains(id) {
      if await isInPlace(id) { return true }
    }
    return false
  }
  /// So many files are looked for at once.
  static let looks = 16

  /// What went anew lies here under its new number too. A file is known by the news. A folder is not, and the system may
  /// be too busy to say it the first time.
  private func liesAlone(_ new: String) async throws -> Bool {
    if try mirror.item(new)?.kind == .folder {
      for _ in 0..<Self.askings {
        if await isInPlace(new) { return true }
        try await world.sleep(Self.look)
      }
    }
    return await isInPlace(new)
  }
  private func isInPlace(_ id: String) async -> Bool {
    guard let place = await world.place(id), !place.pathComponents.contains(".Trash"), Stillness.Look(place) != nil
    else { return false }
    // Another file may have come into its place, under its name.
    return await world.holder(place) ?? id == id
  }

  private func restore(_ row: SpaceItem) async throws -> SpaceItem {
    let intent = try outbox.restore(row, epoch: try await epoch(), now: world.clock())
    do {
      let change = try await deliver(intent)
      try await journal.absorb(change)
    } catch Ending.takeItem {
      // The answer was lost, and before it was asked for again the news have said that it is back. Or the person has laid
      // it into the trash again: there it stays, whether the space has heard of that or not.
      try await journal.catchUp()
      guard try mirror.isLive(row.id) else { throw Trouble.unreachable }
    }
    guard try !outbox.isLeaving(row.id) else { throw Trouble.unreachable }
    if row.kind == .folder { try looksAnew(in: row.id) }
    // Not before that: when it is cut off, the open question says that nobody has looked through the folder yet.
    try outbox.close(intent.key)
    try outbox.unbin(row.id)
    try outbox.forget(vanished: row.id)
    guard let now = try mirror.item(row.id), now.state == .active else { throw Trouble.unreachable }
    return now
  }

  // Read -------------------------------------------------------------------------------------------

  /// The content of a file, and the row it belongs to. Its version is on the disk before the content is.
  func content(
    of id: String, into folder: URL, loader: Loader, site: URL?, progress: @escaping (Int64) -> Void = { _ in }
  ) async throws -> (URL, SpaceItem) {
    if let row = try mirror.item(id), row.kind == .catalog {
      let file = folder.appendingPathComponent(UUID().uuidString)
      try CatalogFile.content(id, site: site).write(to: file)
      return (file, row)
    }
    do {
      let first = try await client.download(id)
      guard let version = first.item.contentV else { throw Trouble.refused(nil) }
      var address: URL? = first.url
      let file = try await Download(folder: folder, loader: loader, sleep: world.sleep).bring(
        id, version: version,
        address: {
          defer { address = nil }
          if let address { return address }
          return try await self.client.download(id, contentV: version).url
        }, progress: progress)
      // The system asks for it by its own number, so what went anew lies here by itself. It has to be known before the
      // base is: the old one may be handed over once more, and would be written over what has just come.
      if try outbox.hasGoneAnew(as: id) { try outbox.stands(id) }
      try outbox.setBase(of: id, to: version)
      try keepLastCopy(broughtNow: first.item)
      guard try isBesideItsFolder(id), var thrown = try outbox.inBin(id) else { return (file, first.item) }
      thrown.contentV = version
      return (file, thrown)
    } catch let refusal as Refusal where refusal.verdict.step == .noSuchItem {
      try await journal.catchUp()
      // It stays in the trash of this Mac, though nobody can bring its content.
      if try isInBin(id) || notGone().contains(id) { throw Trouble.waits }
      throw Ending.gone
    }
  }

  /// Asks the server what is new. Whatever the system or the app is told next, it comes from the mirror.
  func refresh(missed: Bool = false) async throws -> Journal.Channel {
    do {
      let channel = try await journal.catchUp(missed: missed)
      try show(.good)
      return channel
    } catch {
      try failed(error)
      throw error
    }
  }

  /// What makes room here must still be in the space, and a file may have been erased there, or the whole space brought
  /// back from a copy, since it was last asked. So no room is made before it has answered now.
  func mayMakeRoom() async -> Bool {
    guard (try? await refresh()) != nil, let state = try? board.state() else { return false }
    return !state.isOfOtherHistory
  }

  static let tidying: TimeInterval = 3600
  /// Once an hour, however often the extension is started: what is no longer wanted. The system is to ask again after
  /// it, for there may be room now.
  @discardableResult
  func tidy() async throws -> Settled {
    let now = world.clock().timeIntervalSince1970
    let last = (try? String(contentsOf: tidied, encoding: .utf8)).flatMap(TimeInterval.init)
    if let last, (0..<Self.tidying).contains(now - last) {
      return Settled(again: Date(timeIntervalSince1970: last + Self.tidying))
    }
    try Durable.replace(tidied, with: Data("\(now)".utf8))
    try outbox.retry()
    try await forgetGone()
    // Without a connection there is another hour for both.
    do {
      try await client.renewIfDue(now: world.clock())
      try await courier.letGo()
    } catch {
      try failed(error)
    }
    return Settled(isNews: true, again: Date(timeIntervalSince1970: now + Self.tidying))
  }
  var now: Date { world.clock() }

  // ----------------------------------------------------------------------------------------------

  /// How a request ended that the server did not do.
  enum Ending: Error, Equatable {
    case gone
    case takeItem
  }

  private func epoch() async throws -> String {
    if try mirror.cursor == nil { try await journal.catchUp() }
    guard let epoch = try mirror.epoch else { throw Trouble.unreachable }
    return epoch
  }
  /// nil: the journal has no such file. The mirror alone may only be late.
  private func known(_ id: String) async throws -> SpaceItem? {
    if let row = try mirror.item(id) { return row }
    try await journal.catchUp()
    return try mirror.item(id)
  }

  private func deliver(
    _ intent: Outbox.Intent, _ cargo: Cargo? = nil, _ progress: @escaping (Int64) -> Void = { _ in }
  ) async throws -> SpaceChange {
    var intent = intent
    // Its error has ended with its folder, and that is back. Nobody knows any more what was wrong.
    if intent.isTold, try problem(of: intent) == nil {
      try outbox.retry(key: intent.key)
      intent = try outbox.intent(intent.key) ?? intent
    }
    let end: Courier.End
    if cargo == nil {
      end = try await courier.send(intent)
    } else {
      sending.withLock { $0[intent.key, default: 0] += 1 }
      defer { sending.withLock { $0[intent.key] = $0[intent.key].flatMap { $0 > 1 ? $0 - 1 : nil } } }
      end = try await uploads.pass {
        try await self.courier.send(intent, cargo: cargo, room: self.makeRoom, progress: progress)
      }
    }
    switch end {
    case .done(let change):
      try show(.good)
      return change
    case .later: throw Trouble.unreachable
    case .rests(let date):
      // The system waits longer after every such answer, and hears when it may ask again.
      let at = date.timeIntervalSince1970
      try board.change { $0.easeAt = min($0.easeAt ?? at, at) }
      throw Trouble.rests
    case .told(let heard, _):
      // It is not asked again before its time, and what was wrong then is still on the board.
      let code = try heard ?? problem(of: intent)?.code
      throw code == "QUOTA" || code == "TOO_LARGE" ? Trouble.room : .refused(code)
    case .closed(.noSuchItem, _):
      try await journal.catchUp()
      throw Ending.gone
    case .closed(.takeItem, _): throw Ending.takeItem
    case .closed(let step, let refusal):
      if step == .needRoom { throw Trouble.room }
      throw Trouble.refused(refusal?.code)
    case .stopped(let refusal): throw refusal ?? Refusal.unauthorized
    }
  }

  private func problem(of intent: Outbox.Intent) throws -> Board.Problem? {
    try board.state().problems.first {
      intent.item == $0.item || [$0.item, "lost:\($0.item)"].map(Outbox.creation).contains(intent.key)
    }
  }

  /// The server keeps room for a new file for a day after its last part, and the system never asks again about one that
  /// was deleted on its way. One that is being sent may only have another name in the folder by now.
  private func makeRoom() async throws -> Bool {
    var isMore = try await courier.letGo()
    for (key, upload) in try await heldForNothing() where sending.withLock({ $0[key] }) == nil {
      do {
        isMore = try await courier.letGo([upload]) || isMore
      } catch {
        if isMore { return true }
        throw error
      }
    }
    return isMore
  }

  /// The order matters: first what lies on the disk, then that it is done, and then the news. Whichever of them is
  /// cut off, the system asks again and the server answers with the same.
  private func finish(
    _ change: SpaceChange, of intent: Outbox.Intent, content: FileContent? = nil
  ) async throws -> SpaceItem {
    let row: SpaceItem
    let isAnew = intent.key.hasPrefix(Outbox.creation("lost:"))
    switch (change.item, change.conflict) {
    case (_, .item(let copy)?) where isAnew:
      // Somebody else has a file of its name there, and what went anew lies beside that one.
      row = copy
    case (_, .gone?) where isAnew, (.gone?, nil) where isAnew || intent.route == .folder:
      // It was made, nobody heard of it, and somebody has erased it since. Asked again under the same number, the space
      // would say so for a month, and what lies in the folder here would wait as long.
      try outbox.close(intent.key)
      throw Trouble.unreachable
    case (.item(let item)?, _): row = item
    case (.gone(let id, _)?, .item(let copy)?):
      // Somebody has erased it, and what was written lies beside. Asked again, it is that one and not one more.
      row = copy
      try outbox.done(Outbox.creation("lost:\(id)"), item: copy.id, now: world.clock())
      // Under the old number there is nothing any more, and nobody is to look for it.
      try outbox.catchesUp(id)
      try outbox.forget(copy: id)
    default: throw Trouble.unreachable
    }
    if let content, row.contentV == content.id { try outbox.setBase(of: row.id, to: content.id) }
    // A file that the system has heard of by its own number did not go there with this. Only the first answer says so.
    let known = try mirror.isLive(row.id) ? mirror.item(row.id)?.seq : nil
    let isKnown = try row.kind == .file && known ?? .max <= mirror.told
    if isAnew && (change.existing == true || isKnown) {
      // Somebody else had made it before this was asked, and only the space knew.
      try outbox.done(intent.key, asGuestIn: row.id, now: world.clock())
    } else {
      try outbox.done(intent.key, item: row.id, now: world.clock())
    }
    try await journal.absorb(change)
    try outbox.landed(intent.key, as: row.id)
    try tellOfReplaced()
    return row
  }

  /// The content of a file nobody writes into any more. Any other is put on a list, and the system is told to wait:
  /// a call that is held open until then would take one of its twenty places for the hour of a render.
  private func finished(
    _ file: URL, of item: String, in parent: String? = nil, named name: String = ""
  ) async throws -> FileContent {
    let now = world.clock()
    guard let given = Stillness.Look(file) else { throw ContentId.Failure.fileChanged }
    let live = await look(at: item, in: parent, named: name)
    var watched = Unfinished(item: item, parent: parent, name: name, look: live ?? given, since: now)
    let known = try outbox.unfinished().first { $0.item == item && $0.parent == parent && $0.name == name }
    if let known {
      watched = known
      watched.see(live ?? given, at: now)
    }
    guard Stillness.isFinished(given: given, live: live, since: watched.since, now: now) else {
      try outbox.watch(watched)
      try wakes(now.addingTimeInterval(Stillness.still))
      throw Trouble.unfinished
    }
    let content = try await world.read(file)
    try outbox.unwatch(item)
    try stillOpen(watched, false)
    return content
  }
  /// Only the window of the folder says it, and no notice: the file leaves by itself when its program closes it.
  private func stillOpen(_ file: Unfinished, _ isOpen: Bool) throws {
    let name = try file.name.isEmpty ? mirror.item(file.item)?.name ?? "" : file.name
    let now = world.clock().timeIntervalSince1970
    try board.change { state in
      let isSaid = state.problems.contains { $0.item == file.item && $0.code == "STILL_OPEN" }
      if isSaid == isOpen { return }
      state.problems.removeAll { $0.item == file.item }
      if isOpen {
        state.problems.append(.init(item: file.item, name: name, code: "STILL_OPEN", at: now, parent: file.parent))
      }
    }
  }
  /// The file as it lies in the folder now.
  private func look(at item: String, in parent: String?, named name: String) async -> Stillness.Look? {
    await place(of: item, in: parent, named: name).flatMap(Stillness.Look.init)
  }
  private func place(of item: String, in parent: String?, named name: String) async -> URL? {
    guard let parent else { return await world.place(item) }
    return await world.place(parent)?.appendingPathComponent(name)
  }

  /// A file that is moved onto another one replaces it: the system says so with a deletion and a new name, a moment
  /// apart. The name is free only when the deletion is through. Until then the server would call the new file «… 2».
  @discardableResult
  private func waitForPlace(_ newcomer: String, in parent: String, named name: String) async throws -> Bool {
    let end = world.clock().addingTimeInterval(Self.courtesy)
    while world.clock() < end {
      guard let holder = try mirror.child(of: parent, named: ItemName.forServer(name)), holder.id != newcomer,
        try deletions.isOnItsWay(holder.id, now: world.clock())
      else { return true }
      try await world.sleep(Self.look)
    }
    return false
  }

  /// Every answer goes through here: what can be thrown becomes what the system understands, and the app sees it.
  /// `lost`: what is to be done when the space has no such file any more.
  private func answer(
    _ item: String, _ name: String, in parent: String? = nil,
    lost: () async throws -> Reply = { throw Ending.gone }, _ body: () async throws -> Reply
  ) async throws -> Reply {
    do {
      let reply: Reply
      do { reply = try await body() } catch Ending.gone { reply = try await lost() }
      // The system would take the last copies away with it.
      if reply == .noSuchItem, try notGone().contains(item) { throw Trouble.waits }
      try show(nil)
      switch reply {
      case .trouble, .excluded: break
      default:
        // It is back, and what the space has refused is on this disk only.
        if try owesContent(reply) { break }
        try board.change { state in state.problems.removeAll { $0.isOf(item, in: parent, named: name) } }
      }
      return reply
    } catch {
      return try explain(error, at: item, name, in: parent)
    }
  }

  /// Throws only what says that nobody waits for an answer any more.
  func explain(_ error: Error, at item: String, _ name: String, in parent: String? = nil) throws -> Reply {
    switch error {
    case Ending.gone: return .noSuchItem
    // The system sees that itself, and brings the new one.
    case ContentId.Failure.fileChanged: return .trouble(.unreachable)
    case ContentId.Failure.size:
      try trouble(at: item, name, "TOO_LARGE", in: parent)
      return .trouble(.room)
    case let trouble as Trouble:
      switch trouble {
      case .refused(let code): try self.trouble(at: item, name, code ?? "UNKNOWN", in: parent)
      case .room: try self.trouble(at: item, name, "QUOTA", in: parent)
      case .unreachable: try show(.offline)
      default: break
      }
      return .trouble(trouble)
    default:
      if Task.isCancelled || error is CancellationError { throw CancellationError() }
      return .trouble(try failed(error))
    }
  }

  /// `parent`: of a new file.
  private func trouble(at item: String, _ name: String, _ code: String, in parent: String? = nil) throws {
    let now = world.clock().timeIntervalSince1970
    try board.change { state in
      let old = state.problems.first { $0.isOf(item, in: parent, named: name) }
      state.problems.removeAll { $0.isOf(item, in: parent, named: name) }
      state.problems.append(
        .init(item: item, name: name, code: code, at: now, parent: parent, since: old.map { $0.since ?? $0.at }))
    }
    // The file that was to be told about with this one is told about alone.
    for key in [item, Outbox.creation(item)] {
      for old in try outbox.gaveUp(key) {
        guard let row = try mirror.item(old.item) else { continue }
        try board.add(.returned, .init(item: row.id, name: row.name, reason: old.reason))
      }
    }
  }

  @discardableResult
  private func failed(_ error: Error) throws -> Trouble {
    if error is Journal.OtherHistory {
      try show(.otherHistory)
      return .unreachable
    }
    // Who is shown the door hears nothing more, and the door says it. On the disk before the folder is over: whoever
    // takes it away must know that everything in it is to be put aside.
    if let named = (error as? Refusal)?.details.epoch, let epoch = try mirror.epoch, named != epoch {
      try board.change { $0.hasOtherHistory = true }
    }
    switch Verdict.of(error).step {
    case .signIn:
      try show(.signIn)
      return .signIn
    case .removeFolder:
      let why = (error as? Refusal)?.details.reason
      try board.change { $0.why = why }
      try show(.removed)
      return .unreachable
    case .hold:
      try show(.hold)
      return .unreachable
    case .updateSoty:
      try show(.updateSoty)
      return .waits
    default:
      try show(.offline, isDown: error is Refusal)
      return .unreachable
    }
  }

  /// nil: nobody has asked the server. Another history is not over with the next answer: the files here are of the old
  /// one until the app has put them aside and made the folder anew, with a new board.
  /// `isDown`: whether the server has answered; nil when that is not known, and then it stays as it was.
  private func show(_ heard: Board.Connection?, isDown: Bool? = nil) throws {
    let now = world.clock()
    let known = try board.state().connection
    let connection = known == .otherHistory ? known : heard ?? known
    let stages = try deletions.stages(now: now)
    let entries = try deletions.entries()
    var questions: [Board.Question] = []
    var waiting = try outbox.waiting(now: now)
    // Said after every answer, and what is leaving may be thousands of files.
    if waiting > 0 { waiting = try outbox.waiting(now: now, but: leaving(outbox.moved())) }
    for (group, stage) in stages.sorted(by: { $0.key < $1.key }) {
      let ids = entries[group] ?? []
      switch stage {
      case .ask(let files, let gone):
        let before = try deletions.gone(before: group)
        let folder = try mirror.commonFolder(of: ids, gone: before.flatMap { ($0.files ?? [:]).keys })
        questions.append(
          .init(
            group: group, files: files, gone: gone,
            until: gone > 0 ? before.map { $0.at + Self.trash }.min() : nil, folder: folder?.name,
            catalogs: try mirror.catalogs(leavingWith: ids)))
      // It has not gone yet, whatever it waits for: the server, the look, or a file that was taken out of it.
      case .send: waiting += ids.count
      case .putBack(_, let gone) where connection != .good: waiting += gone.count
      default: break
      }
    }
    if connection != .good { waiting += try outbox.wantedBack().count }
    try board.change { state in
      // The system hears of both that nobody answers, and waits with the file, up to twenty minutes.
      if heard == .offline || heard == .hold, state.connection == .good || state.easeAt == nil {
        state.easeAt = now.timeIntervalSince1970
      }
      (state.connection, state.waiting, state.questions) = (connection, waiting, questions)
      state.isDown = connection == .offline && isDown ?? (state.isDown == true) ? true : nil
    }
  }
}

extension Reason {
  init(_ code: String?, _ catalogs: [String] = []) {
    switch code {
    case "IN_USE": self = .inUse(catalogs)
    case "NO_DELETE": self = .noRight
    case "CHANGED_SINCE": self = .changed
    default: self = .kept
    }
  }
}

/// What programs and systems leave beside the files of a person.
enum Unwanted: Equatable {
  case service
  /// A program for the Mac is a folder of thousands of files.
  case program
  /// The file of a catalogue is made here, and a copy of it is not another catalogue.
  case catalog

  init?(_ name: String, isLink: Bool, isFolder: Bool) {
    let key = ItemName.key(name)
    if isLink || [".ds_store", "desktop.ini", "thumbs.db", "icon\r"].contains(key) || key.hasPrefix("~$")
      || key.hasPrefix(".~lock.")
    {
      self = .service
    } else if isFolder, key.hasSuffix(".app") {
      self = .program
    } else if !isFolder, key.hasSuffix(CatalogFile.ending) {
      self = .catalog
    } else {
      return nil
    }
  }
}

extension SpaceItem {
  /// Where it is shown in Soty. `site` is the space there, `https://…/team/<space>`.
  func address(_ site: URL) -> URL {
    switch kind {
    case .catalog: return URL(string: CatalogFile.address(id, site: site)) ?? site
    case .folder: return URL(string: "\(site.absoluteString)?folder=\(id)") ?? site
    case .file: return URL(string: "\(site.absoluteString)?item=\(id)") ?? site
    }
  }
}

/// «Назва.sotycatalog»: the address of the catalogue in Soty and nothing else. Nothing is downloaded for it.
///
/// The space knows it as «Назва». The ending is only on this disk, where the system chooses the program by it.
enum CatalogFile {
  static let ending = ".sotycatalog"
  static func onDisk(_ name: String) -> String { name + ending }
  static func inSoty(_ name: String) -> String {
    name.lowercased().hasSuffix(ending) ? String(name.dropLast(ending.count)) : name
  }
  /// `site` is the space in Soty, `https://…/team/<space>`. The query is that of `catalogManagerRoute`.
  static func address(_ id: String, site: URL?) -> String {
    guard let site else { return "" }
    return "\(site.absoluteString)?updater=1&catalog=\(id)"
  }
  static func content(_ id: String, site: URL?) -> Data { Data((address(id, site: site) + "\n").utf8) }
  /// Of the catalogue whose address the file has, whatever that of Soty was when it was laid here.
  static func id(in file: URL) -> String? {
    guard let reader = try? FileHandle(forReadingFrom: file), let content = try? reader.read(upToCount: 2_048),
      let line = String(bytes: content, encoding: .utf8)
    else { return nil }
    let parts = line.components(separatedBy: "?updater=1&catalog=")
    // One line and nothing else: a note of the person may end with such an address.
    guard parts.count == 2, parts[0].hasPrefix("http"), !parts[0].contains("\n"), parts[1].hasSuffix("\n") else {
      return nil
    }
    return String(parts[1].dropLast())
  }
}
