import FileProvider
import Foundation
import UniformTypeIdentifiers

/// A row of the space, as the system wants it.
final class Item: NSObject, NSFileProviderItem, NSFileProviderItemDecorating {
  private let face: Face
  private let root: String?
  private let isOther: Bool
  init(_ face: Face, root: String?, isOther: Bool) { (self.face, self.root, self.isOther) = (face, root, isOther) }

  private var row: SpaceItem { face.item }

  var itemIdentifier: NSFileProviderItemIdentifier { .init(row.id) }
  var parentItemIdentifier: NSFileProviderItemIdentifier {
    if face.nameInBin != nil { return .trashContainer }
    guard let parent = row.parentId, parent != root else { return .rootContainer }
    return .init(parent)
  }
  var filename: String { face.filename }
  var itemVersion: NSFileProviderItemVersion {
    .init(contentVersion: Data(face.contentVersion.utf8), metadataVersion: Data(face.version.utf8))
  }

  var contentType: UTType {
    let ending = (filename as NSString).pathExtension
    switch row.kind {
    case .folder:
      // The project of a montage program is a folder too. «Звіт 12.05» is not a type of its own.
      let type = ending.isEmpty ? nil : UTType(filenameExtension: ending, conformingTo: .directory)
      return type?.isDeclared == true ? type! : .folder
    case .file, .catalog: return UTType(filenameExtension: ending, conformingTo: .data) ?? .data
    }
  }
  /// Who may not delete may still try: the window says why not, and the server refuses. Without the capability the
  /// Finder would only have a grey line in its menu.
  var capabilities: NSFileProviderItemCapabilities {
    let all: NSFileProviderItemCapabilities = [
      .allowsReading, .allowsRenaming, .allowsReparenting, .allowsTrashing, .allowsDeleting,
    ]
    // For a folder that is «may have something put in».
    return row.kind == .catalog ? all : all.union(.allowsWriting)
  }
  /// Nobody needs to see «.sotycatalog».
  var fileSystemFlags: NSFileProviderFileSystemFlags {
    let all: NSFileProviderFileSystemFlags = [.userReadable, .userWritable]
    switch row.kind {
    case .folder: return all.union(.userExecutable)
    case .file: return all
    case .catalog: return all.union(.pathExtensionHidden)
    }
  }

  var documentSize: NSNumber? { row.size.map(NSNumber.init(value:)) }
  var contentModificationDate: Date? { row.modifiedAt.flatMap(ServerTime.read) }
  var creationDate: Date? { contentModificationDate }

  var contentPolicy: NSFileProviderContentPolicy {
    NSFileProviderContentPolicy(rawValue: face.hold.rawValue) ?? .downloadEagerlyAndKeepDownloaded
  }

  var userInfo: [AnyHashable: Any]? { face.facts }
  var decorations: [NSFileProviderItemDecorationIdentifier]? {
    var all: [String] = []
    if face.keep == true { all.append("kept") }
    if row.kind == .catalog { all.append("catalog") } else if face.isHeld { all.append("held") }
    // The id of the build stands before them in Info.plist as well.
    let start = (Bundle.main.bundleIdentifier ?? "") + (isOther ? ".other" : "")
    return all.map { .init(rawValue: "\(start).\($0)") }
  }
}

/// The space itself, and the trash of this Mac.
final class Container: NSObject, NSFileProviderItem {
  let itemIdentifier: NSFileProviderItemIdentifier
  let filename: String
  init(_ id: NSFileProviderItemIdentifier, name: String) { (itemIdentifier, filename) = (id, name) }

  var parentItemIdentifier: NSFileProviderItemIdentifier { .rootContainer }
  var contentType: UTType { .folder }
  var capabilities: NSFileProviderItemCapabilities { [.allowsReading, .allowsWriting] }
  var itemVersion: NSFileProviderItemVersion {
    .init(contentVersion: Data("0".utf8), metadataVersion: Data("0".utf8))
  }
}
