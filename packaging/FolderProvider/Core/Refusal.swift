import Foundation

// What the program does about an answer that is not a success. The table is DESIGN section 6 with the codes the
// server really sends; `Examples/refusals.json` is the same table for the other clients and for the server.
//
// The files of a person leave the disk only when the server says that the folder is over: `403` with RIGHT_LOST or
// FOLDER_OFF, or with MOUNT_CLOSED and one of the reasons in `Refusal.over`. A proxy, a gateway or a bug on the way
// can produce any status, so everything that is not in the table counts as a broken connection.

struct Verdict: Equatable {
  enum Step: String, Codable, CaseIterable {
    /// Ask again later. Nothing on the disk changes.
    case wait
    /// The pass has ended: the person signs in again. The files and the queue stay.
    case signIn
    /// The person no longer has this folder: what was not sent is put aside and the folder goes.
    case removeFolder
    /// The folder stays, nothing is sent until the space is open again.
    case hold
    /// This version of Soty is too old to send anything.
    case updateSoty
    /// An error at the file, with the way to repeat it.
    case tellPerson
    /// An error at the file until the file or the room in the space changes.
    case needRoom
    /// The deleted file returns to its place, with the reason.
    case putBack
    /// Too many files for one deletion: the person is asked, and nothing is repeated without an answer.
    case askPerson
    /// The server has no such file any more.
    case noSuchItem
    /// The folder of the file is gone: the journal names the nearest one that is alive.
    case findParent
    /// Somebody was faster: the row in the answer is the truth.
    case takeItem
    /// `/uploads` once more under the same `op`; it says what is missing.
    case askUploadAgain
    /// The same, and every part is sent again.
    case sendAllParts
    /// The server has let the upload go: a new `op` for the same file, name and base.
    case sendAnew
    /// The new token belongs to somebody: make another one.
    case anotherToken
    /// The journal no longer reaches back to the cursor: a new list.
    case rebuild
  }
  let step: Step
  /// The intent is over: the next action of the person is another one, with another `op`.
  var closes = false
  /// Counts towards the ten refusals after which the person is told.
  var counts = false
}

struct Refusal: Error, Equatable {
  let status: Int
  /// Only what the answer itself calls `error`.
  let code: String?
  var body = Data()
  var retryAfter: TimeInterval?

  /// There is no token on this computer that the server would take.
  static let unauthorized = Refusal(status: 401, code: "UNAUTHORIZED")

  init(status: Int, code: String?, body: Data = Data(), retryAfter: TimeInterval? = nil) {
    (self.status, self.code, self.body, self.retryAfter) = (status, code, body, retryAfter)
  }
  init(_ answer: HTTPURLResponse, _ body: Data) {
    struct Named: Decodable { let error: String }
    self.init(
      status: answer.statusCode,
      code: (try? JSONDecoder().decode(Named.self, from: body))?.error,
      body: body,
      retryAfter: answer.value(forHTTPHeaderField: "retry-after").flatMap(TimeInterval.init)
        .map { min(max($0, 0), 3600) })
  }

  /// What an answer says beside its code. A detail that cannot be read is not there; the code still counts.
  struct Details {
    var epoch, reason, field: String?
    var need, free, max: Int64?
    /// In CONFIRM_MANY: how many files would go.
    var files: Int?
    /// The parts of an upload that have come.
    var have: [Int]?
    var item: SpaceRow?
  }
  var details: Details {
    func read<T: Decodable>(_ name: String) -> T? {
      guard let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let value = fields[name],
        let one = try? JSONSerialization.data(withJSONObject: [value])
      else { return nil }
      return (try? JSONDecoder().decode([T].self, from: one))?.first
    }
    return Details(
      epoch: read("epoch"), reason: read("reason"), field: read("field"), need: read("need"), free: read("free"),
      max: read("max"), files: read("files"), have: read("have"), item: read("item"))
  }

  /// When nothing of a request about many was done: every row with its reason. The answer itself is named after the
  /// first of them.
  var refused: [RefusedRow] {
    struct Rows: Decodable { let refused: [RefusedRow] }
    return (try? JSONDecoder().decode(Rows.self, from: body))?.refused ?? []
  }

  var verdict: Verdict {
    if let code, let known = Self.known[status]?[code] {
      // This pass is over, and the folder perhaps not: the person has signed in again (REPLACED), or the server is
      // newer and has a reason of its own.
      if known.step == .removeFolder, code == "MOUNT_CLOSED", !Self.over.contains(details.reason ?? "") {
        return Verdict(step: .signIn)
      }
      return known
    }
    switch status {
    case 426: return Verdict(step: .updateSoty)
    case 408, 429: return Verdict(step: .wait)
    case 500: return Verdict(step: .wait, counts: true)
    case 401, 403: return Verdict(step: .wait, counts: true)
    // The server is newer than this program, or the program is wrong. The person has to see it.
    case 400..<500: return Verdict(step: code == nil ? .wait : .tellPerson, counts: true)
    default: return Verdict(step: .wait)
    }
  }

  /// Why a computer is closed for good.
  static let over: Set<String> = ["UNMOUNTED", "SIGNED_OUT", "RIGHT_LOST", "FOLDER_OFF"]

  /// By the status too: a code under another status did not come from this server.
  static let known: [Int: [String: Verdict]] = [
    400: [
      "BAD_NAME": closing(.tellPerson), "TOO_DEEP": closing(.tellPerson), "BAD_UPLOAD": closing(.tellPerson),
      "BAD_FIELD": closing(.tellPerson), "BAD_JSON": closing(.tellPerson), "OP_REQUIRED": closing(.tellPerson)
    ],
    401: ["UNAUTHORIZED": Verdict(step: .signIn)],
    403: [
      "RIGHT_LOST": Verdict(step: .removeFolder), "FOLDER_OFF": Verdict(step: .removeFolder),
      "MOUNT_CLOSED": Verdict(step: .removeFolder), "NO_DELETE": closing(.putBack)
    ],
    404: ["GONE": closing(.noSuchItem), "PARENT_GONE": closing(.findParent), "UPLOAD_GONE": closing(.sendAnew)],
    409: [
      "SPACE_BLOCKED": Verdict(step: .hold), "TOKEN_USED": Verdict(step: .anotherToken),
      "CYCLE": closing(.tellPerson), "OP_REUSED": closing(.tellPerson), "VERSION_CHANGED": closing(.takeItem),
      "QUOTA": Verdict(step: .needRoom), "TOO_LARGE": closing(.needRoom),
      "PARTS_MISSING": Verdict(step: .askUploadAgain), "UPLOAD_DONE": Verdict(step: .askUploadAgain),
      "UPLOAD_EXPIRED": closing(.sendAnew), "IN_USE": closing(.putBack), "CHANGED_SINCE": closing(.putBack),
      "CONFIRM_MANY": closing(.askPerson)
    ],
    410: ["CURSOR_EXPIRED": Verdict(step: .rebuild)],
    422: ["CHECKSUM": Verdict(step: .sendAllParts, counts: true)],
    429: ["BUSY": Verdict(step: .wait)],
    500: ["INTERNAL": Verdict(step: .wait, counts: true)],
    503: ["STORAGE_UNAVAILABLE": Verdict(step: .wait)]
  ]
  private static func closing(_ step: Verdict.Step) -> Verdict { Verdict(step: step, closes: true) }
}

/// The storage did not take a part. Its address may have run out, so the upload is asked about again.
struct PartRefused: Error, Equatable {
  let status: Int
}

extension Verdict {
  /// Of anything a request can end with. What is not an answer is a broken connection.
  static func of(_ error: Error) -> Verdict {
    if let refusal = error as? Refusal { return refusal.verdict }
    if error is PartRefused { return Verdict(step: .askUploadAgain, counts: true) }
    return Verdict(step: .wait)
  }
}
