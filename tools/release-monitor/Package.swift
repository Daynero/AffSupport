// swift-tools-version:5.9
import PackageDescription

// The owner's release monitor: a menu-bar app that reads the release runner's
// run directory and says, in Ukrainian, whether a release is moving, where it
// is, roughly how long is left and whether it needs him. It starts nothing.
//
// Built with SwiftPM alone (no Xcode project): see build.sh.
let package = Package(
  name: "SotyReleaseMonitor",
  platforms: [.macOS(.v13)],
  products: [
    .executable(name: "SotyReleaseMonitor", targets: ["SotyReleaseMonitor"])
  ],
  targets: [
    .target(name: "ReleaseStatusCore"),
    .executableTarget(name: "SotyReleaseMonitor", dependencies: ["ReleaseStatusCore"]),
    .testTarget(name: "ReleaseStatusCoreTests", dependencies: ["ReleaseStatusCore"])
  ],
  swiftLanguageVersions: [.v5]
)
