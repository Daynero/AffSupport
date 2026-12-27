import AppKit
import FileProvider

/// «Відкрити папку «Назва»»: a row of the menu for each space that is a folder of this Mac and is
/// turned on. No folders, no rows. The folders themselves belong to `packaging/FolderProvider`;
/// this only asks the system which ones there are.
final class FolderMenu {
  struct Folder: Equatable {
    let id: String
    let name: String
  }

  private weak var menu: NSMenu?
  private let above: NSMenuItem
  private let say: (Phrase) -> String
  private var folders: [Folder] = []
  private var items: [NSMenuItem] = []

  /// The rows come right after `above`.
  init(menu: NSMenu, above: NSMenuItem, say: @escaping (Phrase) -> String) {
    self.menu = menu
    self.above = above
    self.say = say
  }

  /// The system answers a moment later, into a menu that may be open by then.
  func refresh() {
    NSFileProviderManager.getDomainsWithCompletionHandler { [weak self] domains, error in
      // An error says nothing about the folders: the rows stay.
      guard error == nil else { return }
      let found = Self.shown(
        domains.filter { $0.userEnabled && !$0.isDisconnected }
          .map { Folder(id: $0.identifier.rawValue, name: $0.displayName) })
      DispatchQueue.main.async { self?.show(found) }
    }
  }

  func show(_ found: [Folder]) {
    guard found != folders else { return }
    folders = found
    draw()
  }

  static func shown(_ folders: [Folder]) -> [Folder] {
    folders.filter { !$0.name.isEmpty }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Also after a change of the language.
  func draw() {
    guard let menu else { return }
    items.forEach(menu.removeItem)
    let start = menu.index(of: above) + 1
    items = folders.enumerated().map { offset, folder in
      let item = NSMenuItem(
        title: say(.openFolder(Self.short(folder.name))), action: #selector(open(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = folder.id
      menu.insertItem(item, at: start + offset)
      return item
    }
  }

  /// A menu is as wide as its longest row.
  static func short(_ name: String) -> String {
    name.count <= 40 ? name : "\(name.prefix(39))…"
  }

  @objc private func open(_ sender: NSMenuItem) {
    guard let id = sender.representedObject as? String else { return }
    let domain = NSFileProviderDomain(identifier: .init(id), displayName: sender.title)
    guard let manager = NSFileProviderManager(for: domain) else { return NSSound.beep() }
    manager.getUserVisibleURL(for: .rootContainer) { [weak self] url, _ in
      DispatchQueue.main.async {
        if let url, NSWorkspace.shared.open(url) { return }
        // It has gone since the menu was drawn.
        NSSound.beep()
        self?.refresh()
      }
    }
  }
}
