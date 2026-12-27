import Foundation

/// The one connection of this computer to the signals of its spaces, as a machine that is told what has happened and
/// says what to do. It is only the short way: `/check` finds what it has lost. The names of the channels are secret,
/// and so is every text that comes from the server about them.
struct FolderLine {
  enum Step: Equatable {
    case open, close
    case send(String)
    /// The channel is ours, or its name is an old one: the journal knows what was missed, and the new name.
    case ask(String)
    /// Its last word. `isLost`: this computer is named in it.
    case rights(String, isLost: Bool)
    case change(String, SpaceSignal)

    static func == (one: Step, other: Step) -> Bool {
      switch (one, other) {
      case (.open, .open), (.close, .close): return true
      case (.send(let a), .send(let b)): return a == b
      case (.ask(let a), .ask(let b)): return a == b
      case (.rights(let a, let isA), .rights(let b, let isB)): return a == b && isA == isB
      case (.change(let a, let one), .change(let b, let other)): return a == b && one.seq == other.seq
      default: return false
      }
    }
  }

  static let pulse: TimeInterval = 25
  /// A connection that a sleep or a hotel has cut says nothing about it.
  static let silence: TimeInterval = 100
  static let longestPause: TimeInterval = 30
  static let patience: TimeInterval = 15
  /// Before a channel that was refused is asked for again.
  static let courtesy: TimeInterval = 300

  private enum State: Equatable {
    case closed(until: Date)
    case opening(since: Date)
    case open
  }
  private struct Channel {
    let name: Secret
    var isJoined = false
    var ref = ""
    var askedAt: Date
  }

  /// The key of the site, which every page of Soty carries. It opens nothing without the name of a channel.
  let key: String
  private var state = State.closed(until: .distantPast)
  private var wanted: [String: Secret] = [:]
  private var channels: [String: Channel] = [:]
  private var ref = 0
  private var heardAt = Date.distantPast
  private var pulsedAt = Date.distantPast
  private var failures = 0

  init(key: String) { self.key = key }

  func isLive(_ domain: String) -> Bool { state == .open && channels[domain]?.isJoined == true }

  static func address(of base: URL, key: String) -> URL? {
    guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
    parts.scheme = parts.scheme == "http" ? "ws" : "wss"
    parts.path = "/realtime/v1/websocket"
    parts.queryItems = [.init(name: "apikey", value: key), .init(name: "vsn", value: "1.0.0")]
    return parts.url
  }

  /// The channels there are now, by the folder.
  mutating func want(_ names: [String: Secret], now: Date) -> [Step] {
    wanted = names
    if names.isEmpty, state != .closed(until: .distantPast) {
      (state, channels) = (.closed(until: .distantPast), [:])
      return [.close]
    }
    return state == .open ? join(now: now) : []
  }
  private mutating func join(now: Date) -> [Step] {
    var steps: [Step] = []
    for (domain, channel) in channels.sorted(by: { $0.key < $1.key }) where wanted[domain] != channel.name {
      steps.append(.send(message("phx_leave", channel, ref: next())))
      channels[domain] = nil
    }
    for (domain, name) in wanted.sorted(by: { $0.key < $1.key }) where channels[domain] == nil {
      var channel = Channel(name: name, askedAt: now)
      channel.ref = next()
      channels[domain] = channel
      steps.append(
        .send(
          message(
            "phx_join", channel, ref: channel.ref,
            [
              "config": [
                "broadcast": ["ack": false, "self": false], "presence": ["key": ""], "postgres_changes": [Any](),
                "private": true
              ] as [String: Any],
              "access_token": key
            ])))
    }
    return steps
  }

  mutating func opened(now: Date) -> [Step] {
    (state, heardAt, pulsedAt, channels) = (.open, now, now, [:])
    return join(now: now)
  }
  /// `chance`: from 0 to 1. A server that starts anew must not have all the computers back in one second.
  mutating func closed(now: Date, chance: Double) -> [Step] {
    channels = [:]
    guard !wanted.isEmpty else { return [] }
    failures += 1
    let pause = min(Self.longestPause, pow(2, Double(min(failures, 5))))
    state = .closed(until: now.addingTimeInterval(pause * chance))
    return []
  }
  /// The computer was asleep, and the connection is dead whatever it says.
  mutating func awoke(now: Date, chance: Double) -> [Step] {
    guard !wanted.isEmpty else { return [] }
    return [.close] + closed(now: now, chance: chance)
  }

  mutating func tick(now: Date, chance: Double) -> [Step] {
    if wanted.isEmpty { return [] }
    switch state {
    case .closed(let until):
      guard now >= until else { return [] }
      state = .opening(since: now)
      return [.open]
    case .opening(let since):
      return now.timeIntervalSince(since) > Self.patience ? [.close] + closed(now: now, chance: chance) : []
    case .open:
      if now.timeIntervalSince(heardAt) > Self.silence { return [.close] + closed(now: now, chance: chance) }
      var steps: [Step] = []
      for (domain, channel) in channels.sorted(by: { $0.key < $1.key })
      where !channel.isJoined && now.timeIntervalSince(channel.askedAt) > Self.patience {
        // Asked again, with the name that is right now.
        channels[domain] = nil
        steps.append(.ask(domain))
      }
      if now.timeIntervalSince(pulsedAt) >= Self.pulse {
        pulsedAt = now
        steps.append(.send(text(["topic": "phoenix", "event": "heartbeat", "payload": [:] as [String: Any], "ref": next()])))
      }
      return steps
    }
  }

  /// `mount`: by what the server knows a folder of this computer.
  mutating func heard(_ text: String, now: Date, mount: (String) -> String?) -> [Step] {
    heardAt = now
    guard let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
      let topic = message["topic"] as? String, let event = message["event"] as? String,
      let (domain, channel) = channels.first(where: { Self.topic($0.value) == topic })
    else { return [] }
    let payload = message["payload"] as? [String: Any] ?? [:]
    switch event {
    case "phx_reply":
      guard message["ref"] as? String == channel.ref, !channel.isJoined else { return [] }
      if payload["status"] as? String == "ok" {
        channels[domain]?.isJoined = true
        failures = 0
      } else {
        // An old name, and `want` brings the new one. When it is the right one, the server is not well.
        rest(domain, until: now.addingTimeInterval(Self.courtesy))
      }
      return [.ask(domain)]
    case "phx_error", "phx_close":
      rest(domain, until: now)
      return [.ask(domain)]
    case "broadcast":
      guard let content = payload["payload"], JSONSerialization.isValidJSONObject(content),
        let bytes = try? JSONSerialization.data(withJSONObject: content)
      else { return [] }
      if payload["event"] as? String == "change", let signal = try? JSONDecoder().decode(SpaceSignal.self, from: bytes) {
        return [.change(domain, signal)]
      }
      if payload["event"] as? String == "rights", let signal = try? JSONDecoder().decode(RightsSignal.self, from: bytes) {
        let isLost = mount(domain).map { signal.lost.contains($0) } ?? false
        // The server lets an old channel stand open, and nothing comes through it any more.
        channels[domain] = nil
        wanted[domain] = nil
        return [.send(self.message("phx_leave", channel, ref: next())), .rights(domain, isLost: isLost)]
      }
      return []
    default: return []
    }
  }

  // ----------------------------------------------------------------------------------------------

  private mutating func rest(_ domain: String, until date: Date) {
    channels[domain]?.isJoined = false
    channels[domain]?.ref = ""
    channels[domain]?.askedAt = date
  }
  private static func topic(_ channel: Channel) -> String { "realtime:\(channel.name.value)" }
  private mutating func next() -> String {
    ref += 1
    return String(ref)
  }
  private func message(_ event: String, _ channel: Channel, ref: String, _ payload: [String: Any] = [:]) -> String {
    text(["topic": Self.topic(channel), "event": event, "payload": payload, "ref": ref, "join_ref": channel.ref])
  }
  private func text(_ message: [String: Any]) -> String {
    let bytes = try? JSONSerialization.data(withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes])
    return String(decoding: bytes ?? Data(), as: UTF8.self)
  }
}
