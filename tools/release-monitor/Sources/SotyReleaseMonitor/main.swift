import AppKit
import ReleaseStatusCore

// `SotyReleaseMonitor --status|--replay|--render …` answers in the terminal
// and exits; with no arguments it is the menu-bar app.
let arguments = Array(CommandLine.arguments.dropFirst())
if let first = arguments.first, first.hasPrefix("--") {
  exit(MainActor.assumeIsolated { CLI.run(arguments) })
}
MonitorApp.main()
