import CryptoKit
import Foundation

/// What lets this computer into one space: a file that only this person can read, in the folder the app shares
/// with its extension.
struct Pass: Codable, Equatable {
  var token: Secret
  /// The next token. It is here before the server hears its hash: the answer may be lost, and ten minutes later
  /// the server takes nothing but this one.
  var next: Secret?
  /// The server has said yes to `next`.
  var nextIsTaken = false
  /// Of the hardware this pass was given to.
  var hostHash: String
  var expiresAt: Date?
}

final class PassStore {
  /// Of 90 days.
  static let renewBefore: TimeInterval = 30 * 86_400

  private let file: URL
  private let hostHash: String

  init(file: URL, hostHash: String = HostHash.current) {
    (self.file, self.hostHash) = (file, hostHash)
  }

  /// A new secret. The page that asks the server for a pass gets the hash and never the secret.
  func create() throws -> String {
    try locked {
      let pass = Pass(token: .random(), hostHash: hostHash)
      try write(pass)
      return pass.token.hash
    }
  }

  func granted(until date: Date) throws {
    try change { $0.expiresAt = date }
  }

  /// The token to try, without those the server has just refused. nil: the person has to sign in.
  ///
  /// A pass from other hardware is a copy of a disk, and two computers under one name would overwrite each other
  /// in silence.
  func token(except refused: [Secret] = []) throws -> Secret? {
    guard let pass = try read(), !hostHash.isEmpty, pass.hostHash == hostHash else { return nil }
    let order = pass.nextIsTaken ? [pass.next, pass.token] : [pass.token, pass.next]
    return order.compactMap { $0 }.first { !refused.contains($0) }
  }

  /// The server has done something for `token`. Once that is the new one, the old one has no use.
  func answered(_ token: Secret) throws {
    guard try read()?.next == token else { return }
    try change { pass in
      guard pass.next == token else { return }
      (pass.token, pass.next, pass.nextIsTaken) = (token, nil, false)
    }
  }

  /// The token to renew with, already on the disk; nil while the pass is fresh. One that was made before and got
  /// no answer is offered again: the server may know it already.
  func nextToken(now: Date) throws -> Secret? {
    guard let pass = try read() else { return nil }
    if let expiresAt = pass.expiresAt, expiresAt.timeIntervalSince(now) >= Self.renewBefore { return nil }
    try change { if $0.next == nil { ($0.next, $0.nextIsTaken) = (.random(), false) } }
    return try read()?.next
  }

  func renewed(with next: Secret, until date: Date) throws {
    try change { pass in
      if pass.next == next { pass.nextIsTaken = true }
      if pass.next == next || pass.token == next { pass.expiresAt = date }
    }
  }

  func dropNextToken() throws {
    try change { ($0.next, $0.nextIsTaken) = (nil, false) }
  }

  func erase() throws {
    try locked {
      guard unlink(file.path) == 0 || errno == ENOENT else {
        throw Durable.Failure(step: "erase", code: errno)
      }
    }
  }

  func read() throws -> Pass? {
    guard FileManager.default.fileExists(atPath: file.path) else { return nil }
    // Half of a pass lets nobody in: the person signs in again, and the folder stays as it is.
    let bytes = try Data(contentsOf: file)
    return try? JSONDecoder().decode(Pass.self, from: bytes)
  }

  private func change(_ edit: (inout Pass) -> Void) throws {
    try locked {
      guard var pass = try read() else { return }
      let before = pass
      edit(&pass)
      if pass != before { try write(pass) }
    }
  }
  private func write(_ pass: Pass) throws { try Durable.replace(file, with: JSONEncoder().encode(pass)) }
  private func locked<T>(_ body: () throws -> T) throws -> T {
    try Durable.locked(file.appendingPathExtension("lock"), body)
  }
}

enum HostHash {
  /// Empty when this Mac does not say who it is, and with an empty one nobody is let in.
  static let current: String = {
    var id = [UInt8](repeating: 0, count: 16)
    var patience = timespec(tv_sec: 1, tv_nsec: 0)
    guard gethostuuid(&id, &patience) == 0 else { return "" }
    return Hex.text(SHA256.hash(data: Data("soty-folder-host/1\n".utf8) + Data(id)))
  }()
}
