import Foundation

private struct Names: Decodable {
  struct Same: Decodable { let one: String, other: String, same: Bool }
  struct Server: Decodable { let disk: String, server: String }
  struct Person: Decodable { let disk: String, person: String }
  struct Together: Decodable { let one: String, other: String, may: Bool }
  let same: [Same]
  let server: [Server]
  let person: [Person]
  let together: [Together]
}

func nameTests() {
  test("the Finder actions of Soty know its own folders") { _ in
    let cloud = "/Users/somebody/Library/CloudStorage"
    for (path, isOurs) in [
      ("\(cloud)/Soty-Студія/Осінь/a.mp4", true), ("\(cloud)/SotyBeta-Студія/a.mp4", true),
      ("\(cloud)/Soty-Студія", true), ("/Volumes/Home/Library/CloudStorage/Soty-A - B/a.mp4", true),
      ("\(cloud)/GoogleDrive-somebody/Soty-1/a.mp4", false), ("\(cloud)/Sotyka-1/a.mp4", false),
      ("/Users/somebody/Library/Soty-1/a.mp4", false), ("/Users/somebody/Soty – не надіслано/a.mp4", false),
      ("/Users/somebody/Desktop/a.mp4", false),
    ] {
      try same(OurPlace.holds(URL(fileURLWithPath: path)), isOurs, path)
    }
  }
  test("a name in another form of Unicode is the same name") { _ in
    for pair in try examples("names", as: Names.self).same {
      try same(ItemName.same(pair.one, pair.other), pair.same, "\(pair)")
    }
  }
  test("a name goes to the server in one form and without a slash") { _ in
    for name in try examples("names", as: Names.self).server {
      // Swift takes the two forms for equal, so the bytes are compared.
      try same(Array(ItemName.forServer(name.disk).utf8), Array(name.server.utf8), name.disk)
    }
  }
  test("a person sees the slash the Finder shows") { _ in
    for name in try examples("names", as: Names.self).person {
      try same(ItemName.forPerson(name.disk), name.person)
    }
  }
  test("names that differ in case or form cannot lie together") { place in
    let pairs = try examples("names", as: Names.self).together
    for (n, pair) in pairs.enumerated() {
      let mirror = try place.mirror([row("one", in: "folder\(n)", name: pair.one)], cursor: 10 + n)
      let found = try mirror.child(of: "folder\(n)", named: pair.other)
      try same(found == nil, pair.may, "\(pair)")
    }
  }
  test("the old name in another form is not a rename") { place in
    let item: SpaceItem = try decode(row("a", name: "caf\u{e9}.mp4"))
    let outbox = try place.outbox()
    let nothing = try outbox.change(item, name: "cafe\u{301}.mp4", parent: "root", epoch: epoch, now: start)
    try check(nothing == nil)
    let renamed = try outbox.change(item, name: "Caf\u{e9}.mp4", parent: "root", epoch: epoch, now: start)
    let body = fields(renamed?.body ?? Data())
    try same(body["name"] as? String, "Caf\u{e9}.mp4")
    try check(body["parent"] == nil, "it stays where it was")
    try same(body["baseMetaV"] as? Int, 1)
  }
}
