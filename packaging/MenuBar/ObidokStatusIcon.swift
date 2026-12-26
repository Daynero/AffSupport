import AppKit

/// Shows an `ObidokState` on the status item button.
///
/// The template layer is the button's own image, so AppKit tints it for the bar it is on
/// (light, dark, an inactive display's dimmed bar). The colour layer lives in an image
/// view laid exactly over the rectangle the button cell draws its image in; colours depend
/// on the bar's appearance, so that layer is redrawn when `effectiveAppearance` changes.
///
/// Frames are cached. A timer exists only while the state moves (load comet 4/6/8 fps,
/// catalog 4 fps); at rest, and for a progress arc that changes only when the Agent
/// reports a new percentage, nothing is scheduled.
final class ObidokStatusIcon: NSObject {
  private struct CacheKey: Hashable {
    let state: ObidokState
    let dark: Bool
  }

  private weak var button: NSStatusBarButton?
  private let overlay = ObidokColourLayerView()
  private let name: String
  private let say: (Phrase) -> String
  private var state = ObidokState()
  private var timer: Timer?
  private var timerFPS = 0
  private var cache: [CacheKey: (template: NSImage, colour: NSImage?)] = [:]
  private var appearanceObservation: NSKeyValueObservation?
  private var frameObserver: NSObjectProtocol?
  private var motionObserver: NSObjectProtocol?

  init(button: NSStatusBarButton, name: String, say: @escaping (Phrase) -> String) {
    self.button = button
    self.name = name
    self.say = say
    super.init()
    button.imagePosition = .imageOnly
    overlay.imageScaling = .scaleNone
    overlay.imageAlignment = .alignCenter
    overlay.setAccessibilityElement(false)
    button.addSubview(overlay)
    button.postsFrameChangedNotifications = true
    frameObserver = NotificationCenter.default.addObserver(
      forName: NSView.frameDidChangeNotification, object: button, queue: .main
    ) { [weak self] _ in self?.placeOverlay() }
    appearanceObservation = button.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.draw() }
    }
    motionObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.scheduleAnimation() }
    draw()
  }

  deinit {
    timer?.invalidate()
    if let frameObserver { NotificationCenter.default.removeObserver(frameObserver) }
    if let motionObserver { NSWorkspace.shared.notificationCenter.removeObserver(motionObserver) }
  }

  /// Sets what the icon says. The animation frame is the icon's own business.
  func show(_ next: ObidokState) {
    var next = next
    next.frame = 0
    var current = state
    current.frame = 0
    guard next != current else { return }
    // A comet that only changes speed keeps its place instead of jumping back to 12.
    next.frame = next.period == state.period ? state.frame % max(next.period, 1) : 0
    state = next
    scheduleAnimation()
    draw()
  }

  /// The pictures carry their description, so they are made anew.
  func languageChanged() {
    cache.removeAll(keepingCapacity: true)
    draw()
  }

  private var dark: Bool {
    button?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
  }

  private func scheduleAnimation() {
    // With Reduce Motion the comet holds still; its length still says how busy Soty is.
    let fps = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : state.framesPerSecond
    guard fps != timerFPS || (fps > 0) != (timer != nil) else { return }
    timer?.invalidate()
    timer = nil
    timerFPS = fps
    guard fps > 0 else { return }
    let interval = 1 / Double(fps)
    let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in self?.advance() }
    timer.tolerance = interval / 10
    // .common keeps the icon moving while the status menu is open.
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  private func advance() {
    state.frame = (state.frame + 1) % max(state.period, 1)
    draw()
  }

  private func images() -> (template: NSImage, colour: NSImage?) {
    let key = CacheKey(state: state, dark: dark)
    if let cached = cache[key] { return cached }
    // Progress makes up to 101 pictures per task; bound the cache instead of tracking use.
    if cache.count > 512 { cache.removeAll(keepingCapacity: true) }
    let made = ObidokRenderer.statusImages(state, dark: key.dark)
    made.template.accessibilityDescription = accessibilityText()
    cache[key] = made
    return made
  }

  private func draw() {
    guard let button else { return }
    let (template, colour) = images()
    if button.image !== template { button.image = template }
    if overlay.image !== colour { overlay.image = colour }
    overlay.isHidden = colour == nil
    placeOverlay()
  }

  /// Exactly where the button cell draws its image, so the two layers line up pixel for pixel.
  private func placeOverlay() {
    guard let button else { return }
    let rect = button.cell?.imageRect(forBounds: button.bounds) ?? button.bounds
    if overlay.frame != rect { overlay.frame = rect }
  }

  private func accessibilityText() -> String {
    if state.offline { return say(.iconOffline(name)) }
    var text = name
    switch state.kind {
    case .idle: break
    case .load: text = say(.iconWorking(name))
    case .task: text = say(.iconProgress(name, state.progress))
    }
    if state.error { text = say(.iconNeedsAttention(text)) }
    return text
  }
}

/// The colour layer must never take a click meant for the status button beneath it.
final class ObidokColourLayerView: NSImageView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
