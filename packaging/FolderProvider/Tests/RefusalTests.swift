import Foundation

private struct Refusals: Decodable {
  struct Row: Decodable {
    let status: Int, error: String?, reason: String?, step: Verdict.Step, closes: Bool, counts: Bool
    var refusal: Refusal { closed(status, error, reason) }
    var verdict: Verdict { Verdict(step: step, closes: closes, counts: counts) }
  }
  let known: [Row]
  let other: [Row]
}

private func closed(_ status: Int, _ code: String?, _ reason: String?) -> Refusal {
  let body = reason.map { try! JSONSerialization.data(withJSONObject: ["error": orNull(code), "reason": $0] as Fields) }
  return Refusal(status: status, code: code, body: body ?? Data())
}

func refusalTests() {
  test("every code of the server has its action") { _ in
    let known = try examples("refusals", as: Refusals.self).known
    for row in known {
      try same(row.refusal.verdict, row.verdict, "\(row.status) \(row.error ?? "") \(row.reason ?? "")")
    }
    let inTable = Set(Refusal.known.flatMap { status, codes in codes.keys.map { "\(status) \($0)" } })
    try same(inTable, Set(known.map { "\($0.status) \($0.error ?? "")" }))
  }
  test("an answer nobody knows is a broken connection or an error at the file") { _ in
    for row in try examples("refusals", as: Refusals.self).other {
      try same(row.refusal.verdict, row.verdict, "\(row.status) \(row.error ?? "without a code")")
    }
  }
  test("only the answer that the folder is over takes it away") { _ in
    let codes = Refusal.known.values.flatMap(\.keys) + ["SOMETHING_NEW", "ORIGIN_NOT_ALLOWED", ""]
    let reasons = ["UNMOUNTED", "SIGNED_OUT", "RIGHT_LOST", "FOLDER_OFF", "REPLACED", "SOMETHING_NEW", "", nil]
    var removing = Set<String>()
    for status in 100...599 {
      for code in codes.map(Optional.some) + [nil]
      where Refusal(status: status, code: code).verdict.step == .removeFolder {
        removing.insert("\(status) \(code ?? "nothing")")
      }
      for reason in reasons where closed(status, "MOUNT_CLOSED", reason).verdict.step == .removeFolder {
        removing.insert("\(status) \(reason ?? "nothing")")
      }
    }
    try same(removing, ["403 RIGHT_LOST", "403 FOLDER_OFF", "403 UNMOUNTED", "403 SIGNED_OUT"])
  }
  test("a computer that is signed in anew needs a new pass, and nothing else") { place in
    for reason in ["REPLACED", "SOMETHING_NEW", nil] {
      try same(closed(403, "MOUNT_CLOSED", reason).verdict, Verdict(step: .signIn))
    }
    let passes = try place.signedIn()
    let server = FakeServer(.refused(403, "MOUNT_CLOSED", ["reason": "REPLACED"]))
    let error = try await failure { _ = try await place.client(server, passes: passes).list() }
    try same(error as? Refusal, .unauthorized)
  }
  test("a broken connection is waited out and never counts") { _ in
    for error in [URLError(.notConnectedToInternet), URLError(.timedOut), URLError(.cancelled)] as [Error] {
      try same(Verdict.of(error), Verdict(step: .wait))
    }
  }
  test("the details of a refusal are read one by one") { _ in
    let body = try JSONSerialization.data(withJSONObject: [
      "error": "QUOTA", "need": 5_000_000_000, "free": "much", "have": [1, 3], "item": row("a", seq: 7)
    ] as Fields)
    let answer = HTTPURLResponse(url: FakeServer.base, statusCode: 409, httpVersion: nil, headerFields: nil)!
    let refusal = Refusal(answer, body)
    try same(refusal.code, "QUOTA")
    try same(refusal.details.need, 5_000_000_000)
    try check(refusal.details.free == nil, "one that cannot be read is not there")
    try same(refusal.details.have, [1, 3])
    try same(refusal.details.item?.seq, 7)
  }
  test("the server names the wait, up to an hour") { _ in
    func wait(_ value: String) -> TimeInterval? {
      let answer = HTTPURLResponse(
        url: FakeServer.base, statusCode: 429, httpVersion: nil, headerFields: ["Retry-After": value])!
      return Refusal(answer, Data()).retryAfter
    }
    try same(wait("5"), 5)
    try same(wait("999999"), 3600)
    try same(wait("-3"), 0)
    try check(wait("tomorrow") == nil)
  }
}
