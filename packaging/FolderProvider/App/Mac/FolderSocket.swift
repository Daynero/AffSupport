import Foundation

/// The socket under `FolderLine`.
final class FolderSocket: NSObject, FolderWire, URLSessionWebSocketDelegate {
  enum Event {
    case opened, closed
    case said(String)
  }
  /// In the order in which they came, with the number of the socket they came from.
  let events: AsyncStream<(socket: Int, event: Event)>
  private let out: AsyncStream<(socket: Int, event: Event)>.Continuation

  private let lock = NSLock()
  private var task: URLSessionWebSocketTask?
  private var number = 0
  private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)

  override init() {
    var out: AsyncStream<(socket: Int, event: Event)>.Continuation!
    events = AsyncStream { out = $0 }
    self.out = out
  }

  func open(_ address: URL) {
    let task = session.webSocketTask(with: address)
    lock.withLock {
      self.task?.cancel()
      self.task = task
      number += 1
    }
    task.resume()
    listen(task)
  }
  func send(_ text: String) {
    let task = lock.withLock { self.task }
    // A connection that is lost says so where it is listened to.
    task?.send(.string(text)) { _ in }
  }
  func close() {
    let task = lock.withLock { () -> URLSessionWebSocketTask? in
      defer { self.task = nil }
      number += 1
      return self.task
    }
    task?.cancel(with: .goingAway, reason: nil)
  }
  /// Nothing has been opened or closed since.
  func isLast(_ socket: Int) -> Bool { lock.withLock { number == socket } }

  private func listen(_ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        if case .string(let text) = message { self.tell(.said(text), from: task) }
        self.listen(task)
      case .failure: self.tell(.closed, from: task)
      }
    }
  }
  private func tell(_ event: Event, from task: URLSessionTask) {
    let socket = lock.withLock { () -> Int? in
      guard self.task === task else { return nil }
      // The end is told twice, and once is enough.
      if case .closed = event { self.task = nil }
      return number
    }
    if let socket { out.yield((socket, event)) }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?
  ) { tell(.opened, from: webSocketTask) }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    tell(.closed, from: task)
  }
}
