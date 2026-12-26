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
private func window(_ action: String, _ faces: Face..., told: Fields = ["isOther": false]) throws -> Window? {
  try window(action, faces.map(\.facts), told)
}
private func window(_ action: String, _ facts: [Fields], _ told: Fields?) throws -> Window? {
  func look(_ list: [Fields], _ chosen: [Fields]) throws -> Window? {
    for one in list {
      let rule = NSPredicate(format: one["ActivationRule"] as? String ?? "")
      let fitting = chosen.filter {
        var all: Fields = ["action": action, "sourceItemsCount": chosen.count, "sourceItem": $0]
        all["domainUserInfo"] = told
        return rule.evaluate(with: all)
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
  return try look(settings["NSFileProviderUserInteractions"] as? [Fields] ?? [], facts.map { ["userInfo": $0] })
}

private func menu(_ faces: Face..., told: Fields? = ["isOther": false]) throws -> [String] {
  var all: Fields = ["fileproviderItems": faces.map { ["userInfo": $0.facts] }]
  all["domainUserInfo"] = told
  return try (extensionSettings()["NSExtensionFileProviderActions"] as? [Fields] ?? []).compactMap { action in
    let rule = NSPredicate(format: action["NSExtensionFileProviderActionActivationRule"] as? String ?? "")
    guard rule.evaluate(with: all) else { return nil }
    let id = action["NSExtensionFileProviderActionIdentifier"] as? String
    // The code that is called reads its last part, and the name is a line of the table.
    let name = action["NSExtensionFileProviderActionName"] as? String ?? ""
    guard id?.hasSuffix(".folder-provider.\(name)") == true else { throw Broken(description: "\(id ?? "") is \(name)") }
    return name
  }
}

private func face(
  _ kind: String = "file", mayGo: Bool = true, isHeld: Bool = false, catalogs: Int = 0,
  _ warning: ((Phrases) -> String)? = nil,
  inBin: Bool = false, keep: Bool? = nil
) throws -> Face {
  Face(
    item: try decode(row("one", kind)), version: "1.0", isHeld: isHeld, mayGo: mayGo, catalogs: catalogs,
    warning: warning?(Phrases(.uk)), otherWarning: warning?(Phrases(.en)), nameInBin: inBin ? "one" : nil, keep: keep)
}

func windowTests() {
  test("what the system is told of a file changes together with its form") { _ in
    let told = [
      "catalogs", "isCatalog", "isFolder", "isHeld", "isInBin", "isKept", "mayGo", "otherWarning", "otherWarningMore",
      "warning", "warningMore",
    ]
    // The other language came without a new form: the windows of a file that has none of it yet are those of macOS.
    try same(try face().facts.keys.sorted(), told, "raise Face.form with it")
    try same(Face.form, 1)
  }
  let ways = ["Trash", "Delete", "MoveOut"]
  func video(_ names: String...) throws -> Face { try face(isHeld: true) { $0.held(by: names) } }
  func folder(_ count: Int, _ names: String...) throws -> Face {
    try face("folder", catalogs: count) { $0.folder(count, first: names) }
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
        try window(way, try face("catalog", isHeld: true, \.catalog)),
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
    try same(all.count, 18)
    for alert in all {
      let more = alert["LocalizedSubTitle"]
      try check(more is Fields || (more as? String)?.isEmpty == false, "\(alert["LocalizedTitle"] ?? "")")
    }
    let warnings: [(Phrases) -> String] = [
      { $0.held(by: ["A"]) }, { $0.held(by: ["A", "B"]) }, \.catalog, { $0.folder(1, first: ["A"]) },
      { $0.folder(3, first: ["A", "B"]) },
    ]
    for (number, warning) in warnings.enumerated() {
      let facts = try face(isHeld: true, warning).facts
      for line in ["warning", "warningMore", "otherWarning", "otherWarningMore"] {
        try check((facts[line] as? String)?.isEmpty == false, "\(line) of \(number)")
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

  test("in the other language there are the same windows, menu and badges") { _ in
    let other: Fields = ["isOther": true]
    let one: [Face] = [
      try face(), try face("folder"), try face(mayGo: false), try video("А"), try video("А", "Б", "В"), try folder(1, "А"),
      try folder(10, "А", "Б"), try face("catalog", isHeld: true, \.catalog), try face(inBin: true),
    ]
    func put(_ text: String) -> String { "other.\(text)" }
    for way in ways + ["Copy", "Rename"] {
      for chosen in one.map({ [$0] }) + one.map({ [one[0], $0] }) {
        let facts = chosen.map(\.facts)
        let mine = try window(way, facts, ["isOther": false])
        let its = try window(way, facts, other)
        try same(its?.go, mine?.go.map(put), way)
        guard let mine else { try same(its, nil, way); continue }
        // Either a line of the table, or what is said of this very file.
        let warning = chosen[0].facts
        let isFile = mine.title == warning["warning"] as? String
        try same(its?.title, isFile ? warning["otherWarning"] as? String : put(mine.title), way)
        try same(its?.more, isFile ? warning["otherWarningMore"] as? String : put(mine.more), way)
      }
    }
    try same(
      try window("Trash", try folder(10, "А", "Б"), told: other),
      Window(
        title: "The folder has 10 catalogues: “А”, “Б” and 8 more", more: "They stay with their videos",
        go: "other.delete_rest"))
    try same(try menu(try face(), told: other), ["other.keep", "other.release", "other.open"])
    try same(try menu(try face(keep: true), told: other), ["other.release", "other.open"])
    try same(try menu(try face(inBin: true), told: other), [])

    let badges = (try extensionSettings()["NSFileProviderDecorations"] as? [Fields] ?? []).map { badge -> String in
      let (id, name) = (badge["Identifier"] as? String ?? "", badge["Label"] as? String ?? "")
      return id.hasSuffix(".folder-provider.\(name)") ? name : "\(id) is \(name)"
    }
    try same(badges, ["kept", "catalog", "held", "other.kept", "other.catalog", "other.held"])
  }

  test("a system that says nothing of the language gets its own windows and menu") { _ in
    let held = try video("А")
    let mine = try window("Trash", held)
    try check(mine != nil, "no window")
    try same(try window("Trash", [held.facts], nil), mine, "nothing is told of the folder")
    // A file that was shown before there was a second text: the first says it, and nothing goes unasked.
    for shown in [held, try folder(2, "А", "Б")] {
      let old = shown.facts.filter { !$0.key.hasPrefix("other") }
      for way in ways {
        try same(try window(way, [old], ["isOther": true]), try window(way, shown), "an old file, \(way)")
      }
    }
    try same(try menu(try face(), told: nil), ["keep", "release", "open"])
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
    try same(wanted.count, 36)
    var tables: [[String: String]] = []
    for language in ["en", "uk"] {
      let file = URL(fileURLWithPath: "Extension/\(language).lproj/Localizable.strings")
      let table = try PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil) as? [String: String]
      try same(Set((table ?? [:]).filter { !$0.value.isEmpty }.map(\.key)), wanted, language)
      tables.append(table ?? [:])
    }
    for (one, other) in [(tables[0], tables[1]), (tables[1], tables[0])] {
      for name in one.keys where !name.hasPrefix("other.") { try same(one["other.\(name)"], other[name], name) }
    }
  }
}
