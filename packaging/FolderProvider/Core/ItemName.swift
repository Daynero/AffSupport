import Foundation

/// The same name can be two different rows of bytes: `é` is one character or two, and a disk, a keyboard and a
/// browser do not agree which. The server keeps the first form (NFC).
///
/// A `/` cannot be in a name on a disk. The Finder shows a `:` of the disk as `/`, and the server gives a name
/// with `/` to the folder with `:` in its place.
enum ItemName {
  /// Of one file: did the name change? The case counts, `a.txt` → `A.txt` is a rename.
  static func same(_ one: String, _ other: String) -> Bool { bytes(one) == bytes(other) }

  /// Two of these cannot lie in one folder.
  static func key(_ name: String) -> String {
    name.precomposedStringWithCanonicalMapping.lowercased().precomposedStringWithCanonicalMapping
  }

  /// A name on the disk, as the server takes it.
  static func forServer(_ name: String) -> String {
    name.replacingOccurrences(of: "/", with: ":").precomposedStringWithCanonicalMapping
  }

  /// A name on the disk, as the person sees it in the Finder: for a window or a notice of Soty.
  static func forPerson(_ name: String) -> String { name.replacingOccurrences(of: ":", with: "/") }

  /// The new name to send, or nil when the system only gave the old one back in its own form.
  static func renamed(_ item: SpaceItem, to name: String) -> String? {
    let new = forServer(name)
    return same(item.name, new) ? nil : new
  }

  private static func bytes(_ name: String) -> [UInt8] { Array(name.precomposedStringWithCanonicalMapping.utf8) }
}
