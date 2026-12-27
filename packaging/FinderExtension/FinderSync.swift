import AppKit
import FinderSync
import Foundation
import OSLog
import UniformTypeIdentifiers

private let finderServiceName = "__FINDER_SERVICE_NAME__"
private let finderMenuSuffix = "__FINDER_MENU_SUFFIX__"
private let finderActionPasteboardType = NSPasteboard.PasteboardType(
  "com.wishly.finder-action"
)
private let maximumSelectionCount = 100
private let finderLogger = Logger(
  subsystem: Bundle.main.bundleIdentifier ?? "SotyFinderExtension",
  category: "finder-actions"
)

/// The root is the product name. Dev and beta builds pass a suffix such as " — Soty Dev"
/// so their menu never looks like the stable one; "Soty — Soty Dev" would repeat the
/// name, so the suffix itself becomes the title there.
private let rootMenuTitle: String = {
  let variant = finderMenuSuffix.trimmingCharacters(
    in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "—-"))
  )
  return variant.isEmpty ? "Soty" : variant
}()

private enum TargetFormat: String, CaseIterable {
  case png
  case jpeg
  case webp

  var title: String {
    switch self {
    case .png: "PNG"
    case .jpeg: "JPEG"
    case .webp: "WebP"
    }
  }

  var menuTag: Int {
    switch self {
    case .png: 1_001
    case .jpeg: 1_002
    case .webp: 1_003
    }
  }

  static func from(_ menuItem: NSMenuItem) -> TargetFormat? {
    allCases.first { $0.menuTag == menuItem.tag || $0.title == menuItem.title }
  }

  func matchesSource(_ url: URL) -> Bool {
    switch self {
    case .png:
      url.pathExtension.lowercased() == "png"
    case .jpeg:
      ["jpg", "jpeg"].contains(url.pathExtension.lowercased())
    case .webp:
      url.pathExtension.lowercased() == "webp"
    }
  }
}

/// Raw values are the `kind` the Agent's `POST /native/actions` accepts.
private enum FinderAction: String, CaseIterable {
  case compress
  case compressTrim = "compress-trim"
  case imageConversion = "image-conversion"
  case transcription

  /// Actions that run on the whole selection. Image conversion is not here: it is a
  /// submenu of formats, each with its own filtered path list.
  static let mediaActions: [FinderAction] = [.compress, .compressTrim, .transcription]

  var title: Phrase {
    switch self {
    case .compress: .menuCompress
    case .compressTrim: .menuCompressTrim
    case .imageConversion: .menuConvert
    case .transcription: .menuTranscribe
    }
  }

  var symbolName: String {
    switch self {
    case .compress: "arrow.down.right.and.arrow.up.left"
    case .compressTrim: "crop"
    case .imageConversion: "arrow.left.arrow.right"
    case .transcription: "waveform"
    }
  }

  var menuTag: Int {
    switch self {
    case .compress: 2_001
    case .compressTrim: 2_002
    case .imageConversion: 2_003
    case .transcription: 2_004
    }
  }

  // Finder hands the click back with a copy of the item, so only tag and title survive;
  // the title is the fallback in case the tag is ever lost on the way.
  static func from(_ menuItem: NSMenuItem) -> FinderAction? {
    mediaActions.first {
      $0.menuTag == menuItem.tag || [$0.title.both.en, $0.title.both.uk].contains(menuItem.title)
    }
  }
}

/// What one selected file can be. Each kind allows a set of actions, and a selection
/// shows only the actions every file in it allows.
private enum SelectedFileKind {
  case video
  case audio
  case staticImage

  var actions: Set<FinderAction> {
    switch self {
    case .video: [.compress, .compressTrim, .transcription]
    case .audio: [.transcription]
    case .staticImage: [.imageConversion]
    }
  }
}

private struct FinderActionPayload: Codable {
  let kind: String
  let paths: [String]
  // Present only for image conversion; the synthesized encoder omits nil.
  let format: String?
}

@objc(SotyFinderSync)
final class SotyFinderSync: FIFinderSync {
  private var menuPathsByFormat: [TargetFormat: [String]] = [:]
  private var menuSelectionPaths: [String] = []

  override init() {
    super.init()
    watchVolumes()
    // Finder keeps this process for days: a disk plugged in later must get the menu too.
    for name in [
      NSWorkspace.didMountNotification, NSWorkspace.didUnmountNotification,
      NSWorkspace.didRenameVolumeNotification,
    ] {
      NSWorkspace.shared.notificationCenter.addObserver(
        self, selector: #selector(volumesChanged(_:)), name: name, object: nil)
    }
  }

  @objc private func volumesChanged(_ notification: Notification) { watchVolumes() }

  /// «/» and every mounted volume the person can see: «/» alone gave no menu on an external
  /// disk. Read anew each time, so a volume that is gone leaves the set.
  private func watchVolumes() {
    let volumes =
      FileManager.default.mountedVolumeURLs(
        includingResourceValuesForKeys: nil, options: [.skipHiddenVolumes]) ?? []
    FIFinderSyncController.default().directoryURLs =
      Set(volumes).union([URL(fileURLWithPath: "/", isDirectory: true)])
  }

  override func menu(for menuKind: FIMenuKind) -> NSMenu? {
    guard
      menuKind == .contextualMenuForItems,
      let selection = selectedFiles(),
      !selection.actions.isEmpty
    else { return nil }

    let actionMenu = NSMenu(title: rootMenuTitle)
    actionMenu.autoenablesItems = false

    // Snapshot the selection now: the click callback must never re-query Finder's
    // transient selection, which can already point somewhere else.
    menuSelectionPaths = selection.urls.map(\.path)
    menuPathsByFormat = [:]

    let compressing = [FinderAction.compress, .compressTrim].filter(selection.actions.contains)
    for action in compressing {
      actionMenu.addItem(mediaActionItem(action))
    }

    // No separators: Finder draws one from an extension as an empty, selectable-looking row.
    if selection.actions.contains(.imageConversion) {
      actionMenu.addItem(conversionItem(for: selection.urls))
    }
    if selection.actions.contains(.transcription) {
      actionMenu.addItem(mediaActionItem(.transcription))
    }

    let rootItem = NSMenuItem(title: rootMenuTitle, action: nil, keyEquivalent: "")
    rootItem.image = rootMenuImage()
    rootItem.submenu = actionMenu
    let menu = NSMenu()
    menu.addItem(rootItem)
    return menu
  }

  private func mediaActionItem(_ action: FinderAction) -> NSMenuItem {
    let item = NSMenuItem(
      title: said(action.title),
      action: #selector(performSelectedAction(_:)),
      keyEquivalent: ""
    )
    item.target = self
    item.tag = action.menuTag
    item.image = symbolImage(action.symbolName)
    item.isEnabled = true
    return item
  }

  private func conversionItem(for urls: [URL]) -> NSMenuItem {
    let targetMenu = NSMenu(title: said(FinderAction.imageConversion.title))
    targetMenu.autoenablesItems = false
    var pathsByFormat: [TargetFormat: [String]] = [:]
    for format in TargetFormat.allCases {
      let paths = urls.filter { !format.matchesSource($0) }.map(\.path)
      pathsByFormat[format] = paths
      let item = NSMenuItem(
        title: format.title,
        action: #selector(convertSelectedImages(_:)),
        keyEquivalent: ""
      )
      item.target = self
      item.tag = format.menuTag
      item.isEnabled = !paths.isEmpty
      targetMenu.addItem(item)
    }
    menuPathsByFormat = pathsByFormat

    let convertItem = NSMenuItem(
      title: said(FinderAction.imageConversion.title),
      action: nil,
      keyEquivalent: ""
    )
    convertItem.tag = FinderAction.imageConversion.menuTag
    convertItem.image = symbolImage(FinderAction.imageConversion.symbolName)
    convertItem.submenu = targetMenu
    return convertItem
  }

  @objc private func performSelectedAction(_ sender: NSMenuItem) {
    let paths = menuSelectionPaths
    guard let action = FinderAction.from(sender), !paths.isEmpty else {
      finderLogger.error(
        "Rejected Finder action before encoding: tag=\(sender.tag, privacy: .public), title=\(sender.title, privacy: .public)"
      )
      NSSound.beep()
      return
    }
    send(FinderActionPayload(kind: action.rawValue, paths: paths, format: nil))
  }

  @objc private func convertSelectedImages(_ sender: NSMenuItem) {
    guard
      let format = TargetFormat.from(sender),
      let paths = menuPathsByFormat[format],
      !paths.isEmpty
    else {
      finderLogger.error(
        "Rejected Finder action before encoding: tag=\(sender.tag, privacy: .public), title=\(sender.title, privacy: .public)"
      )
      NSSound.beep()
      return
    }
    send(
      FinderActionPayload(
        kind: FinderAction.imageConversion.rawValue,
        paths: paths,
        format: format.rawValue
      )
    )
  }

  private func send(_ action: FinderActionPayload) {
    finderLogger.notice(
      "Encoding Finder action: kind=\(action.kind, privacy: .public), format=\(action.format ?? "-", privacy: .public), itemCount=\(action.paths.count, privacy: .public)"
    )
    guard
      let data = try? JSONEncoder().encode(action),
      let payload = String(data: data, encoding: .utf8)
    else {
      finderLogger.error("Failed to encode Finder action")
      NSSound.beep()
      return
    }

    let pasteboard = NSPasteboard.withUniqueName()
    pasteboard.declareTypes([finderActionPasteboardType], owner: nil)
    guard pasteboard.setString(payload, forType: finderActionPasteboardType) else {
      finderLogger.error("Failed to write the Finder action pasteboard")
      NSSound.beep()
      return
    }
    let serviceAccepted = NSPerformService(finderServiceName, pasteboard)
    finderLogger.notice(
      "Finder action service result: accepted=\(serviceAccepted, privacy: .public)"
    )
    guard serviceAccepted else { NSSound.beep(); return }
  }

  /// The selected files and the actions all of them allow. Nil when the selection is
  /// empty, too large, or holds anything Soty cannot act on.
  private func selectedFiles() -> (urls: [URL], actions: Set<FinderAction>)? {
    guard
      let urls = FIFinderSyncController.default().selectedItemURLs(),
      !urls.isEmpty,
      urls.count <= maximumSelectionCount
    else { return nil }
    let selected = urls.map { $0.standardizedFileURL }
    if selected.contains(where: OurPlace.holds) { return nil }
    var actions = Set(FinderAction.allCases)
    for url in selected {
      guard let kind = selectedFileKind(url) else { return nil }
      actions.formIntersection(kind.actions)
      if actions.isEmpty { return nil }
    }
    return (selected, actions)
  }
}

private func selectedFileKind(_ url: URL) -> SelectedFileKind? {
  guard url.isFileURL else { return nil }
  guard
    let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .contentTypeKey]),
    values.isRegularFile == true,
    let contentType = values.contentType
  else { return nil }
  // Movie first: a video must get the video actions even if its type also conforms
  // to something broader.
  if contentType.conforms(to: .movie) { return .video }
  if contentType.conforms(to: .audio) { return .audio }
  if contentType.conforms(to: .image), !contentType.conforms(to: .gif) { return .staticImage }
  return nil
}

/// The colour menu icons are painted in, read at every opening because the theme can change
/// while the extension lives. Finder rebuilds the menu from a copy sent over XPC and the
/// template flag does not survive the trip: a template's own black pixels then show as they
/// are, black on a dark menu. So the pixels are painted here.
private func menuIconColor() -> NSColor {
  let dark = UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark"
  return NSColor(white: dark ? 1 : 0, alpha: 0.85)
}

/// A 16 pt menu icon in `menuIconColor`, from the alpha of `source`, kept in proportion and
/// centred. Real bitmaps at 1x and 2x: they survive the copy, a drawing handler would not.
private func menuIcon(_ source: NSImage) -> NSImage {
  let side: CGFloat = 16
  let canvas = NSRect(x: 0, y: 0, width: side, height: side)
  let scale = min(1, side / max(source.size.width, source.size.height))
  let size = NSSize(width: source.size.width * scale, height: source.size.height * scale)
  let target = NSRect(
    x: (side - size.width) / 2, y: (side - size.height) / 2,
    width: size.width, height: size.height)
  let color = menuIconColor()
  let image = NSImage(size: canvas.size)
  for pixels in [16, 32] {
    guard
      let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)
    else { continue }
    // The size in points sets the context's scale, and with it which source bitmap is drawn.
    bitmap.size = canvas.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    source.draw(in: target)
    color.set()
    canvas.fill(using: .sourceIn)
    NSGraphicsContext.restoreGraphicsState()
    image.addRepresentation(bitmap)
  }
  // Where the flag does survive, the system tints by alpha alone and our colour is moot.
  image.isTemplate = true
  return image
}

/// «Обідок» at rest, the same mark as the menu bar. The PNGs are rendered by
/// scripts/render-obidok-icons.sh from the launcher's own renderer: a 16 px pixel bitmap
/// and its 32 px vector @2x.
private func rootMenuImage() -> NSImage? {
  guard let mark = Bundle.main.image(forResource: "SotyMenuTemplate") else { return nil }
  mark.size = NSSize(width: 16, height: 16)
  return menuIcon(mark)
}

private func symbolImage(_ name: String) -> NSImage? {
  NSImage(systemSymbolName: name, accessibilityDescription: nil)?
    .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 13, weight: .regular))
    .map(menuIcon)
}

/// This extension is `<the app>.finder-extension`, and the app speaks to it under its own name.
private func said(_ phrase: Phrase) -> String {
  let own = Bundle.main.bundleIdentifier ?? ""
  let app = own.split(separator: ".").dropLast().joined(separator: ".")
  return phrase.said(in: FinderMenuLanguage.heard(app: app))
}
