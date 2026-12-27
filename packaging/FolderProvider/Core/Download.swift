import Foundation

/// Brings bytes to a file. The tests have their own.
protocol Loader {
  /// Adds what comes to the end of `file`, or begins it anew when the answer is the whole content. Returns the
  /// status.
  func load(_ request: URLRequest, into file: URL, progress: @escaping (Int64) -> Void) async throws -> Int
}

/// The content of one version, whole or not at all. What has come before the line was cut stays and is not asked
/// for again.
struct Download {
  static let attempts = 4

  let folder: URL
  let loader: Loader
  let sleep: (TimeInterval) async throws -> Void

  /// `address` gives a fresh one every time: each is good for ten minutes.
  func bring(
    _ item: String, version: String, address: () async throws -> URL, progress: @escaping (Int64) -> Void
  ) async throws -> URL {
    let part = folder.appendingPathComponent("\(item).\(version.prefix(16)).part")
    var failure: Error = Refusal(status: 503, code: nil)
    for attempt in 1...Self.attempts {
      try Task.checkCancellation()
      do {
        let there = Stillness.Look(part)?.size ?? 0
        var request = URLRequest(url: try await address())
        request.timeoutInterval = 60
        if there > 0 { request.setValue("bytes=\(there)-", forHTTPHeaderField: "range") }
        let status = try await loader.load(request, into: part, progress: progress)
        // 416: everything is there already.
        if status == 403 { throw PartRefused(status: status) }
        guard (200..<300).contains(status) || status == 416 else { throw Refusal(status: status, code: nil) }
        if try FileContent(of: part).id == version {
          let whole = folder.appendingPathComponent(UUID().uuidString)
          try FileManager.default.moveItem(at: part, to: whole)
          return whole
        }
        // The storage has something else, or the disk has lost a piece: nothing of it can be trusted.
        try FileManager.default.removeItem(at: part)
        failure = ContentId.Failure.md5
      } catch {
        if Task.isCancelled { throw CancellationError() }
        // The file is gone, or the person no longer has it: another attempt would hear the same.
        if let refusal = error as? Refusal, refusal.verdict.step != .wait { throw refusal }
        failure = error
      }
      if attempt < Self.attempts { try await sleep(Outbox.pause(attempt)) }
    }
    throw failure
  }

  /// Pieces nobody has asked about for a week.
  func sweep(now: Date) {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    for name in names {
      let file = folder.appendingPathComponent(name)
      if let look = Stillness.Look(file), now.timeIntervalSince(look.changed) > 7 * 86_400 { unlink(file.path) }
    }
  }
}

final class WebLoader: NSObject, Loader {
  func load(_ request: URLRequest, into file: URL, progress: @escaping (Int64) -> Void) async throws -> Int {
    let task = Reception(file: file, progress: progress)
    let settings = URLSessionConfiguration.ephemeral
    settings.urlCache = nil
    let session = URLSession(configuration: settings, delegate: task, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    let data = session.dataTask(with: request)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { turn in
        task.end = { turn.resume(with: $0) }
        data.resume()
      }
    } onCancel: {
      data.cancel()
    }
  }

  private final class Reception: NSObject, URLSessionDataDelegate {
    private let file: URL
    private let progress: (Int64) -> Void
    private var handle: FileHandle?
    private var there: Int64 = 0
    private var failure: Error?
    var end: ((Result<Int, Error>) -> Void)?

    init(file: URL, progress: @escaping (Int64) -> Void) { (self.file, self.progress) = (file, progress) }

    func urlSession(
      _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
      completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard status == 200 || status == 206 else { return completionHandler(.allow) }
      do {
        if !FileManager.default.fileExists(atPath: file.path) {
          let isMade = FileManager.default.createFile(
            atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600])
          guard isMade else { throw CocoaError(.fileWriteUnknown) }
        }
        let handle = try FileHandle(forWritingTo: file)
        if status == 200 { try handle.truncate(atOffset: 0) }
        there = Int64(try handle.seekToEnd())
        self.handle = handle
        completionHandler(.allow)
      } catch {
        failure = error
        completionHandler(.cancel)
      }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
      guard let handle else { return }
      do {
        try handle.write(contentsOf: data)
        there += Int64(data.count)
        progress(there)
      } catch {
        failure = error
        dataTask.cancel()
      }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      try? handle?.close()
      if let error = failure ?? error { return finish(.failure(error)) }
      finish(.success((task.response as? HTTPURLResponse)?.statusCode ?? 0))
    }
    private func finish(_ result: Result<Int, Error>) {
      end?(result)
      end = nil
    }
  }
}
