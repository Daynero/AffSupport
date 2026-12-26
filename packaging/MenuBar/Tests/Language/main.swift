import AppKit

// Compiled and run by run.sh beside it, in .github/workflows/native-language.yml.
// `tell` and `hear` are the app and its sandboxed Finder menu, each a process of its own.

func check(_ condition: Bool, _ name: String) {
  if condition { return }
  fputs("FAILED \(name)\n", stderr)
  exit(1)
}

let arguments = CommandLine.arguments
if arguments.count == 4, arguments[1] == "tell", let language = InterfaceLanguage(rawValue: arguments[3]) {
  FinderMenuLanguage.tell(language, app: arguments[2])
  exit(0)
}
if arguments.count == 3, arguments[1] == "hear" {
  check(NSHomeDirectory().contains("/Library/Containers/"), "the listener is in a sandbox")
  print(FinderMenuLanguage.heard(app: arguments[2]).rawValue)
  exit(0)
}

// The system
check(InterfaceLanguage.ofSystem(["uk-UA", "en-US"]) == .uk, "Ukrainian")
check(InterfaceLanguage.ofSystem(["UK"]) == .uk, "Ukrainian without a country")
check(InterfaceLanguage.ofSystem(["en-GB", "uk-UA"]) == .en, "the first language decides")
check(InterfaceLanguage.ofSystem(["pl-PL"]) == .en, "English for another one")
check(InterfaceLanguage.ofSystem([]) == .en, "English for none")

// The file
let directory = FileManager.default.temporaryDirectory.appendingPathComponent("soty-language-\(getpid())")
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: directory) }
let file = directory.appendingPathComponent(LanguageChoice.fileName)
func write(_ text: String) { try? Data(text.utf8).write(to: file, options: .atomic) }

let choice = LanguageChoice(directory: directory)
check(choice.current == .ofSystem(), "the system's language until one is chosen")
check(!choice.poll(), "nothing has changed")
for language in [InterfaceLanguage.uk, .en, .uk] {
  let changes = choice.current != language
  write("{\"version\":1,\"language\":\"\(language.rawValue)\",\"changedAt\":\"2026-12-26T10:00:00.000Z\"}\n")
  check(choice.poll() == changes, "a change is told once")
  check(choice.current == language && !choice.poll(), "the chosen language")
}
check(LanguageChoice(directory: directory).current == .uk, "it is there after a restart")
for broken in ["", "{", "[]", "{\"version\":2,\"language\":\"en\"}", "{\"version\":1,\"language\":\"de\"}"] {
  write(broken)
  check(!choice.poll() && choice.current == .uk, "a broken file changes nothing: \(broken)")
}
try FileManager.default.removeItem(at: file)
check(!choice.poll() && choice.current == .uk, "neither does one that is gone")

// The rows of the folders
var language = InterfaceLanguage.uk
let menu = NSMenu()
let open = menu.addItem(withTitle: "above", action: nil, keyEquivalent: "")
menu.addItem(withTitle: "below", action: nil, keyEquivalent: "")
let rows = FolderMenu(menu: menu, above: open) { $0.said(in: language) }
func titles() -> [String] { menu.items.map(\.title) }

rows.show(FolderMenu.shown([]))
check(titles() == ["above", "below"], "no folders, no rows")
rows.show(FolderMenu.shown([.init(id: "2", name: "Goor 10"), .init(id: "1", name: "Goor 9"), .init(id: "3", name: "")]))
check(titles() == ["above", "Відкрити папку «Goor 9»", "Відкрити папку «Goor 10»", "below"], "a row for each folder")
check(menu.items[1].target != nil && menu.items[1].action != nil, "a row can be pressed")
language = .en
rows.draw()
check(titles() == ["above", "Open Folder “Goor 9”", "Open Folder “Goor 10”", "below"], "said anew in English")
rows.show([])
check(titles() == ["above", "below"], "the rows go with the folders")
check(FolderMenu.short(String(repeating: "я", count: 41)).count == 40, "a long name is cut")

print("ok")
