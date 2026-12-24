import Foundation

/// Where the system lays the folders of the spaces: `~/Library/CloudStorage/<app without blanks>-<space>`. The actions of
/// Soty in the Finder are silent there: they would download the file and lay what they have made into the space, for
/// everybody. This file is compiled into the Finder extension too, which knows nothing else about the folders.
enum OurPlace {
  /// Of every Soty on this computer, for beta stands beside the one that everybody has.
  static func holds(_ file: URL) -> Bool {
    let parts = file.standardizedFileURL.pathComponents
    return zip(parts, zip(parts.dropFirst(), parts.dropFirst(2))).contains { library, inside in
      library == "Library" && inside.0 == "CloudStorage" && isOurs(inside.1)
    }
  }
  private static func isOurs(_ name: String) -> Bool {
    ["Soty-", "SotyBeta-", "SotyDev-"].contains { name.hasPrefix($0) }
  }
}
