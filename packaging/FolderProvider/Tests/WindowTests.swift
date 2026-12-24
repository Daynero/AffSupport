import Foundation

// The windows before a deletion and the lines of the menu are conditions in Info.plist, and the system asks nobody
// about them. Here they are read as the system reads them. That it does so is seen only on a live Mac.

private struct Window: Equatable {
  let title: String
  let more: String
  /// What the button says that goes on; nil: the window has only «Гаразд».
  let go: String?
}

private func extensionSettings() throws -> Fields {
  let data = try Data(contentsOf: URL(fileURLWithPath: "Extension/Info.plist"))
  let all = try PropertyListSerialization.propertyList(from: data, format: nil) as? Fields
  guard let settings = all?["NSExtension"] as? Fields else { throw Broken(description: "no NSExtension") }
  return settings
}

/// The first that fits any of the chosen files; its own count is of those that fitted the condition around it.
private func window(_ action: String, _ faces: Face...) throws -> Window? {
  func look(_ list: [Fields], _ chosen: [Fields]) throws -> Window? {
    for one in list {
      let rule = NSPredicate(format: one["ActivationRule"] as? String ?? "")
      let fitting = chosen.filter {
        rule.evaluate(with: ["action": action, "sourceItemsCount": chosen.count, "sourceItem": $0])
      }
      guard let first = fitting.first else { continue }
      if let inner = one["SubInteractions"] as? [Fields] {
        if let found = try look(inner, fitting) { return found }
        continue
      }
      guard let alert = one["Alert"] as? Fields else { throw Broken(description: "neither a window nor more") }
      func text(_ key: String) -> String {
        if let format = alert[key] as? Fields, let path = (format["NSStringFormatValues"] as? [String])?.first {
          return (["firstMatchingItem": first] as NSDictionary).value(forKeyPath: path) as? String ?? "nothing"
        }
        return alert[key] as? String ?? ""
      }
      let isOver = (alert["RecoveryOptions"] as? Fields)?["Continue"] as? Bool == false
      let buttons = alert["LocalizedRecoveryOptions"] as? [String: String]
      return Window(title: text("LocalizedTitle"), more: text("LocalizedSubTitle"), go: isOver ? nil : buttons?["Continue"])
    }
    return nil
  }
  let settings = try extensionSettings()
  return try look(settings["NSFileProviderUserInteractions"] as? [Fields] ?? [], faces.map { ["userInfo": $0.facts] })
}

private func menu(_ faces: Face...) throws -> [String] {
  let items = faces.map { ["userInfo": $0.facts] }
  return try (extensionSettings()["NSExtensionFileProviderActions"] as? [Fields] ?? []).compactMap { action in
    let rule = NSPredicate(format: action["NSExtensionFileProviderActionActivationRule"] as? String ?? "")
    guard rule.evaluate(with: ["fileproviderItems": items]) else { return nil }
    return (action["NSExtensionFileProviderActionIdentifier"] as? String)?.components(separatedBy: ".").last
  }
}

private func face(
  _ kind: String = "file", mayGo: Bool = true, isHeld: Bool = false, catalogs: Int = 0, _ warning: String? = nil,
  inBin: Bool = false, keep: Bool? = nil
) throws -> Face {
  Face(
    item: try decode(row("one", kind)), version: "1.0", isHeld: isHeld, mayGo: mayGo, catalogs: catalogs,
    warning: warning, nameInBin: inBin ? "one" : nil, keep: keep)
}

func windowTests() {
  test("what the system is told of a file changes together with its form") { _ in
    let told = ["catalogs", "isCatalog", "isFolder", "isHeld", "isInBin", "isKept", "mayGo", "warning", "warningMore"]
    try same(try face().facts.keys.sorted(), told, "raise Face.form with it")
    try same(Face.form, 1)
  }
  let ukrainian = Phrases("uk")
  let ways = ["Trash", "Delete", "MoveOut"]
  func video(_ names: String...) throws -> Face { try face(isHeld: true, ukrainian.held(by: names)) }
  func folder(_ count: Int, _ names: String...) throws -> Face {
    try face("folder", catalogs: count, ukrainian.folder(count, first: names))
  }

  test("who may not delete hears that before anything happens") { _ in
    for way in ways {
      let no = Window(title: "no_right", more: "who_may", go: nil)
      try same(try window(way, try face(mayGo: false)), no, way)
      try same(try window(way, try face(), try face("folder", mayGo: false)), no, "\(way) of two")
    }
  }

  test("a video of a catalogue does not go, and the window names the catalogue") { _ in
    for way in ways {
      try same(
        try window(way, try video("Реклама 2. Нова")),
        Window(title: "Відео потрібне каталогу „Реклама 2. Нова“", more: "Каталог видаляють у Soty", go: nil), way)
      try same(
        try window(way, try face("catalog", isHeld: true, ukrainian.catalog)),
        Window(title: "Каталог лишиться", more: "Видаляють його в Soty", go: nil), way)
    }
  }

  test("of a folder with catalogues the rest goes") { _ in
    let title = "У теці 10 каталогів: „А“, „Б“ і ще 8"
    let more = "Вони та їхні відео лишаться"
    let some = try folder(10, "А", "Б")
    try same(try window("Trash", some), Window(title: title, more: more, go: "delete_rest"))
    try same(try window("Delete", some), Window(title: title, more: more, go: "delete_rest"))
    try same(try window("MoveOut", some), Window(title: title, more: more, go: "take_out"))
  }

  test("of several files with a catalogue among them the rest goes") { _ in
    for held in [try video("А"), try folder(1, "А")] {
      try same(try window("Trash", try face(), held), Window(title: "some_stay", more: "rest_goes", go: "delete_rest"))
      try same(try window("MoveOut", try face(), held), Window(title: "some_stay", more: "rest_goes", go: "take_out"))
    }
  }

  test("what is taken out of the folder is gone for everybody, and the window says so") { _ in
    try same(try window("MoveOut", try face()), Window(title: "file_goes", more: "for_all", go: "take_out"))
    try same(try window("MoveOut", try face("folder")), Window(title: "folder_goes", more: "for_all", go: "take_out"))
    try same(try window("MoveOut", try face(), try face("folder")), Window(title: "some_go", more: "for_all", go: "take_out"))
  }

  // Seen on macOS 27: without a second line the Finder shows a window of its own words, and none of our buttons.
  test("every window has two lines") { _ in
    func alerts(_ value: Any) -> [Fields] {
      if let list = value as? [Any] { return list.flatMap(alerts) }
      guard let fields = value as? Fields else { return [] }
      return (fields["Alert"] as? Fields).map { [$0] } ?? fields.values.flatMap(alerts)
    }
    let all = alerts(try extensionSettings()["NSFileProviderUserInteractions"] ?? [])
    try same(all.count, 9)
    for alert in all {
      let more = alert["LocalizedSubTitle"]
      try check(more is Fields || (more as? String)?.isEmpty == false, "\(alert["LocalizedTitle"] ?? "")")
    }
    for phrases in [ukrainian, Phrases("en")] {
      let folders = [phrases.folder(1, first: ["A"]), phrases.folder(3, first: ["A", "B"])]
      for warning in [phrases.held(by: ["A"]), phrases.held(by: ["A", "B"]), phrases.catalog] + folders {
        let facts = try face(isHeld: true, warning).facts
        for line in ["warning", "warningMore"] { try check((facts[line] as? String)?.isEmpty == false, warning) }
      }
    }
  }

  test("there is no window before what can be undone") { _ in
    for way in ["Trash", "Delete", "Copy", "CopyOut", "Move", "Rename"] {
      try same(try window(way, try face()), nil, way)
      try same(try window(way, try face("folder"), try face()), nil, "\(way) of two")
    }
  }

  test("nothing stands in the way out of the trash of this Mac") { _ in
    for way in ways {
      try same(try window(way, try face(mayGo: false, inBin: true)), nil, way)
      try same(try window(way, try face("folder", inBin: true), try face(inBin: true)), nil, "\(way) of two")
    }
  }

  test("the menu has the lines that do something") { _ in
    try same(try menu(try face()), ["keep", "release", "open"])
    try same(try menu(try face("folder", keep: false)), ["keep", "release", "open"])
    try same(try menu(try face(keep: true)), ["release", "open"])
    try same(try menu(try face(keep: true), try face()), ["keep", "release"])
    try same(try menu(try face("catalog", isHeld: true)), ["open"], "it takes no room")
    try same(try menu(try face(inBin: true)), [])
  }

  test("every text of the windows and of the menu is there in both languages") { _ in
    var wanted: Set<String> = []
    func collect(_ value: Any, _ key: String = "") {
      if let fields = value as? Fields { for (key, value) in fields { collect(value, key) } }
      if let list = value as? [Any] { list.forEach { collect($0, key) } }
      let texts = ["LocalizedTitle", "LocalizedSubTitle", "Continue", "Cancel", "Label", "NSExtensionFileProviderActionName"]
      if let text = value as? String, texts.contains(key) { wanted.insert(text) }
    }
    collect(try extensionSettings())
    try same(wanted.count, 18)
    for language in ["en", "uk"] {
      let file = URL(fileURLWithPath: "Extension/\(language).lproj/Localizable.strings")
      let table = try PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil) as? [String: String]
      try same(Set((table ?? [:]).filter { !$0.value.isEmpty }.map(\.key)), wanted, language)
    }
  }
}
