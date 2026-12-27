import Foundation

/// Before a folder goes, everything in it that Soty does not have is copied into the home folder and compared. A file
/// that cannot be copied keeps the whole folder where it is.
struct FolderAside {
  /// Something is still written, cannot be read, or has no room. The next attempt goes on from here.
  struct Unfinished: Error, Equatable { let isRoom: Bool }
  struct Found: Equatable {
    let file: URL
    /// From the folder of the space on.
    let path: [String]
  }

  /// nil: they cannot be read, and then all that lies on this disk is put aside.
  let mirror: Mirror?
  let outbox: Outbox?
  /// The system or the extension has something to say about these, and their content is read whatever their size is.
  /// nil: the system did not say anything, and this holds for every file.
  let suspects: Set<String>?
  /// To read it brings nothing from the server.
  let isHere: (URL) -> Bool
  /// The space has answered now. What lay in the trash of Soty when it was last asked may be erased by this time.
  var isListNew = true

  /// What lies in the folder and is in no list of the space was never sent: a new file, a program, a link. A file of
  /// the space is one of them when its content is not the version that came from there.
  func find(in ground: URL) throws -> [Found] {
    var found: [Found] = []
    try walk(ground, try mirror?.root, [], &found)
    return found
  }

  /// The trash of this folder goes with the folder, and Soty may have erased what lies in it. `folder`: where it is put
  /// aside. nil: Soty may not look into it.
  func findThrown(in ground: URL, as folder: String) throws -> [Found]? {
    let trash = ground.appendingPathComponent(".Trash")
    let names: [String]
    do {
      names = try FileManager.default.contentsOfDirectory(atPath: trash.path).sorted()
    } catch CocoaError.fileReadNoSuchFile {
      return []
    } catch { return nil }
    var known: [String: String] = [:]
    for id in try outbox?.binned() ?? [] { if let name = try outbox?.nameInBin(id) { known[ItemName.key(name)] = id } }
    var found: [Found] = []
    for name in names where Unwanted(name, isLink: false, isFolder: false) != .service {
      let file = trash.appendingPathComponent(name)
      guard let what = Self.kind(file), isHere(file) else { continue }
      let id = try known[ItemName.key(name)].flatMap { try isInSpace($0) ? $0 : nil }
      if what == .folder {
        try walk(file, id, [folder, name], &found)
      } else if try isUnsent(file, id.flatMap { try mirror?.item($0) }, isRead: true) {
        found.append(Found(file: file, path: [folder, name]))
      }
    }
    return found
  }
  /// Of what lies in the trash and cannot be read: may there be a file that the space does not have?
  func hasLastCopies() throws -> Bool {
    guard let outbox else { return true }
    return try outbox.stays().contains { try $0.value.isKept && !isInSpace($0.key) }
  }
  /// In its folder, or in the trash of Soty with all that was above it.
  private func isInSpace(_ id: String) throws -> Bool {
    guard let mirror, try outbox?.isBehind(id) != true else { return false }
    if try mirror.isLive(id) { return true }
    let way = try mirror.way(id)
    return try isListNew && way.last == mirror.root && way.dropLast().allSatisfy { try mirror.item($0) != nil }
  }

  private func walk(_ place: URL, _ id: String?, _ path: [String], _ found: inout [Found]) throws {
    for name in try FileManager.default.contentsOfDirectory(atPath: place.path).sorted() {
      if name == ".Trash" || Unwanted(name, isLink: false, isFolder: false) == .service { continue }
      let file = place.appendingPathComponent(name)
      guard let what = Self.kind(file), isHere(file) else { continue }
      var row: SpaceItem?
      if let id { row = try mirror?.child(of: id, onDisk: name) }
      if what == .folder {
        try walk(file, row?.kind == .folder ? row?.id : nil, path + [name], &found)
      } else if try isUnsent(file, row) {
        found.append(Found(file: file, path: path + [name]))
      }
    }
  }
  /// `isRead`: only its name says which file it is, and another one may have come to it.
  private func isUnsent(_ file: URL, _ row: SpaceItem?, isRead: Bool = false) throws -> Bool {
    guard let row, row.kind != .folder else { return true }
    // A file of its own can have the name of a catalogue and its ending.
    if row.kind == .catalog { return CatalogFile.id(in: file) != row.id }
    let base = try outbox?.base(of: row.id)
    let isSuspect = try isRead || suspects?.contains(row.id) ?? true
    if !isSuspect, base == row.contentV, Stillness.Look(file)?.size == row.size { return false }
    // What cannot be read is not known to be sent.
    return (try? FileContent(of: file).id) != (base ?? row.contentV)
  }

  // Copies ---------------------------------------------------------------------------------------

  /// All of them are there and have been compared, or this fails after it has done what it could.
  static func save(
    _ found: [Found], into aside: URL,
    copier: (URL, URL) throws -> Void = { try FileManager.default.copyItem(at: $0, to: $1) }
  ) throws {
    var trouble: Unfinished?
    for one in found {
      do {
        try copy(one.file, to: one.path.reduce(aside) { $0.appendingPathComponent($1) }, copier)
      } catch {
        // What the person has taken away meanwhile holds nothing up.
        if kind(one.file) == nil { continue }
        let isRoom = (error as? CocoaError)?.code == .fileWriteOutOfSpace
        trouble = Unfinished(isRoom: isRoom || trouble?.isRoom == true)
      }
    }
    if let trouble { throw trouble }
  }

  private static func copy(_ file: URL, to place: URL, _ copier: (URL, URL) throws -> Void) throws {
    let files = FileManager.default
    if isSame(file, place) { return }
    let folder = place.deletingLastPathComponent()
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    let half = folder.appendingPathComponent(".\(UUID().uuidString)")
    defer { try? files.removeItem(at: half) }
    try copier(file, half)
    guard isSame(file, half) else { throw Unfinished(isRoom: false) }
    // What an attempt before this one has saved is not written over: the file has changed since.
    let (stem, ending) = (place.deletingPathExtension().lastPathComponent, place.pathExtension)
    var free = place
    var number = 2
    while kind(free) != nil {
      if isSame(half, free) { return }
      free = folder.appendingPathComponent("\(stem) \(number)\(ending.isEmpty ? "" : ".\(ending)")")
      number += 1
    }
    try files.moveItem(at: half, to: free)
  }

  /// To the last byte. A file may be larger than any that Soty takes.
  static func isSame(_ one: URL, _ other: URL) -> Bool {
    guard let what = kind(one), what == kind(other), what != .folder else { return false }
    if what == .link {
      let targets = [one, other].map { try? FileManager.default.destinationOfSymbolicLink(atPath: $0.path) }
      return targets[0] != nil && targets[0] == targets[1]
    }
    guard let first = try? FileHandle(forReadingFrom: one) else { return false }
    defer { try? first.close() }
    guard let second = try? FileHandle(forReadingFrom: other) else { return false }
    defer { try? second.close() }
    while true {
      let isOver: Bool? = autoreleasepool {
        guard let some = try? first.read(upToCount: 1 << 20) ?? Data(),
          let same = try? second.read(upToCount: 1 << 20) ?? Data(), some == same
        else { return nil }
        return some.isEmpty
      }
      guard let isOver else { return false }
      if isOver { return true }
    }
  }

  private enum Kind { case folder, link, file }
  private static func kind(_ file: URL) -> Kind? {
    var state = stat()
    guard lstat(file.path, &state) == 0 else { return nil }
    switch state.st_mode & S_IFMT {
    case S_IFDIR: return .folder
    case S_IFLNK: return .link
    default: return .file
    }
  }

  /// How many files of the person lie there. The note of Soty is not one of them, and a program is one file.
  static func count(in aside: URL) -> Int {
    let all = FileManager.default.enumerator(
      at: aside, includingPropertiesForKeys: [.isDirectoryKey, .isPackageKey], options: [.skipsPackageDescendants])
    var count = 0
    while let file = all?.nextObject() as? URL {
      if FolderWords.notes.contains(file.lastPathComponent) || file.lastPathComponent == ".DS_Store" { continue }
      let what = try? file.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey])
      if what?.isDirectory != true || what?.isPackage == true { count += 1 }
    }
    return count
  }
}
