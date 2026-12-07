import Foundation

/// Reads the current run and every earlier one, and turns them into a status.
/// Reads only: nothing here writes, starts or stops anything.
public final class MonitorEngine {
  public let locator: RunLocator
  private var journals: [String: (modified: Date, events: [JournalEvent])] = [:]
  private var resources: [String: (modified: Date, events: [JournalEvent])] = [:]
  private var alone: [String: (at: Date, model: DurationModel)] = [:]

  public init(locator: RunLocator) { self.locator = locator }

  public struct Reading {
    public let status: ReleaseStatus
    public let files: RunFiles
  }

  /// The status of the run to show, or nil when there has never been one.
  public func read(now: Date = Date(), directory: URL? = nil) -> Reading? {
    let all = locator.runDirectories()
    guard let current = directory ?? all.last else { return nil }
    let files = RunFileReader.read(current)
    let model = durations(from: all.filter { $0.standardizedFileURL != current.standardizedFileURL })
    let status = StatusDeriver.derive(files, model: model, now: now, processAlive: Self.processAlive)
    return Reading(status: status, files: files)
  }

  /// One run, now, without scanning the configured roots: its history comes
  /// from its own runner root and is refreshed every `historyEvery` seconds.
  /// The read a poll can afford on a slow or removable disk.
  public func read(directory: URL, now: Date, historyEvery: TimeInterval) -> Reading {
    let key = directory.standardizedFileURL.path
    if alone[key].map({ now.timeIntervalSince($0.at) >= historyEvery }) ?? true {
      let siblings = RunLocator(
        roots: [directory.deletingLastPathComponent().path], globalPointer: URL(fileURLWithPath: "/dev/null")
      ).runDirectories().filter { $0.standardizedFileURL.path != key }
      alone[key] = (now, durations(from: siblings))
    }
    let files = RunFileReader.read(directory)
    let status = StatusDeriver.derive(files, model: alone[key]!.model, now: now, processAlive: Self.processAlive)
    return Reading(status: status, files: files)
  }

  /// A run as it stood at `moment`, for a replay: the journal up to then, and
  /// every other run (this root's included) as history.
  public func read(directory: URL, asOf moment: Date) -> Reading {
    let files = RunFileReader.read(directory).asOf(moment)
    return Reading(status: StatusDeriver.derive(files, model: history(except: directory), now: moment), files: files)
  }

  /// Durations from every run but `directory`, including its own siblings
  /// whatever the configured roots say.
  public func history(except directory: URL) -> DurationModel {
    let siblings = RunLocator(
      roots: [directory.deletingLastPathComponent().path], globalPointer: URL(fileURLWithPath: "/dev/null")
    ).runDirectories()
    var unique: [String: URL] = [:]
    for url in locator.runDirectories() + siblings where url.standardizedFileURL != directory.standardizedFileURL {
      unique[url.standardizedFileURL.path] = url
    }
    return durations(from: unique.values.sorted { RunLocator.activity($0) < RunLocator.activity($1) })
  }

  /// Durations from earlier runs, oldest first so the window keeps the newest.
  /// A journal is parsed again only when it changed.
  public func durations(from directories: [URL]) -> DurationModel {
    var model = DurationModel()
    for directory in directories {
      let file = directory.appendingPathComponent("journal.ndjson")
      let modified =
        (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date ?? .distantPast
      let key = file.standardizedFileURL.path
      if journals[key]?.modified != modified {
        let text = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        journals[key] = (modified, RunFileReader.parseJournal(text))
      }
      model.learn(from: journals[key]!.events)
      model.learn(from: cached(directory.appendingPathComponent("resources.ndjson"), in: &resources) {
        RunFileReader.parseResources($0)
      })
    }
    return model
  }

  private func cached(
    _ file: URL, in cache: inout [String: (modified: Date, events: [JournalEvent])],
    parse: (String) -> [JournalEvent]
  ) -> [JournalEvent] {
    let modified =
      (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date ?? .distantPast
    let key = file.standardizedFileURL.path
    if cache[key]?.modified != modified {
      cache[key] = (modified, parse((try? String(contentsOf: file, encoding: .utf8)) ?? ""))
    }
    return cache[key]!.events
  }

  /// Whether `pid` still runs: nil when the system will not say.
  public static func processAlive(_ pid: Int32) -> Bool? {
    if kill(pid, 0) == 0 { return true }
    switch errno {
    case ESRCH: return false
    case EPERM: return true
    default: return nil
    }
  }
}
