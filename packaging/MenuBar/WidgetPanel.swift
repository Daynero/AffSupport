import AppKit
import WebKit

/// Borderless, so it would refuse key status by default; it takes it (Esc must reach it)
/// without activating Soty, because the panel is non-activating.
final class SotyWidgetPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

/// After a Finder action the panel shows without taking the keyboard, and AppKit spends the
/// first click on a window that is not key on making it key: the page never saw it, so the
/// close button worked only from the second click. Every click on the card is meant for it.
final class SotyWidgetWebView: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The floating progress widget under the menu-bar icon.
///
/// The page is the Agent's own `/local/widget`, reached through `/local?to=` like the
/// «Open Soty» item reaches `/local`: that redirect is what hands the page its session.
/// The page draws the card, its radius and its shadow; the panel is a transparent,
/// shadowless window that takes the size the page asks for and keeps the card under the
/// icon. Around the card the page leaves a transparent gutter for that shadow (`Gutter`):
/// the panel is placed and clamped by the card, and the gutter does not catch clicks.
///
/// Bridge (CONTRACT «Місток сторінка ↔ нативне вікно»), handler name `soty`:
///   page → shell  {type:"size", width, height} | {type:"collapse"} | {type:"expand"} | {type:"close"}
///   shell → page  window.sotyWidget?.setMode("list" | "pill") after every show.
///
/// The web view is made on first show and released 60 s after the panel hides, so an
/// idle Soty holds no WebKit processes.
final class SotyWidgetController: NSObject, WKNavigationDelegate, WKUIDelegate {
  enum Mode: String {
    case list
    case pill
  }

  /// The transparent margin the page keeps around its card for the card's shadow, in
  /// points. The size the page reports includes it. Mirrors `--widget-gutter-top`,
  /// `--widget-gutter-inline` and `--widget-gutter-bottom` in apps/web/src/styles/widget.css;
  /// tests/launcher-menu-bar.test.ts holds the two equal.
  enum Gutter {
    static let top: CGFloat = 20
    static let inline: CGFloat = 28
    static let bottom: CGFloat = 40
  }

  private static let releaseDelay: TimeInterval = 60
  /// Until the page reports its own size: the list card in the approved mockup, plus its gutter.
  private static let initialSize = NSSize(
    width: 340 + 2 * Gutter.inline, height: 120 + Gutter.top + Gutter.bottom)
  /// Between the card and the screen edge.
  private static let screenMargin: CGFloat = 8
  /// Between the menu bar and the top of the card.
  private static let anchorGap: CGFloat = 4

  private let pageURL: URL
  private let agentHost: String
  private let agentPort: Int
  private let inspectable: Bool
  private let anchor: () -> NSStatusBarButton?
  private var panel: SotyWidgetPanel?
  private var webView: WKWebView?
  private var pageReady = false
  private var presentWhenReady: Bool?
  private var contentSize = SotyWidgetController.initialSize
  private var releaseWork: DispatchWorkItem?
  private var outsideClickMonitor: Any?
  private var localClickMonitor: Any?
  private var keyMonitor: Any?
  private var outsidePointerMonitor: Any?
  private var localPointerMonitor: Any?
  private(set) var mode: Mode = .list
  private var language: InterfaceLanguage?

  /// Called when the page could not be loaded, so the next click can try again.
  var onLoadFailure: (() -> Void)?

  init(agentBaseURL: URL, inspectable: Bool, anchor: @escaping () -> NSStatusBarButton?) {
    var components = URLComponents(url: agentBaseURL.appendingPathComponent("local"), resolvingAgainstBaseURL: false)!
    components.queryItems = [URLQueryItem(name: "to", value: "/local/widget")]
    pageURL = components.url!
    agentHost = agentBaseURL.host ?? "127.0.0.1"
    agentPort = agentBaseURL.port ?? 80
    self.inspectable = inspectable
    self.anchor = anchor
    super.init()
  }

  var isVisible: Bool { panel?.isVisible == true }

  func toggleFromIcon() {
    if isVisible || presentWhenReady != nil { hide() } else { show(fromIcon: true) }
  }

  /// From the icon the person asked for it: it takes key (Esc works) and opens as the list.
  /// A Finder action shows it without taking the keyboard from the app in front.
  func show(fromIcon: Bool) {
    releaseWork?.cancel()
    releaseWork = nil
    if fromIcon { mode = .list }
    loadPageIfNeeded()
    if pageReady {
      present(takeKey: fromIcon)
    } else {
      // An empty transparent panel would be an invisible window eating clicks: wait for the page.
      presentWhenReady = (presentWhenReady ?? false) || fromIcon
    }
  }

  func hide() {
    presentWhenReady = nil
    removeMonitors()
    anchor()?.highlight(false)
    guard let panel, panel.isVisible else {
      scheduleRelease()
      return
    }
    panel.orderOut(nil)
    scheduleRelease()
  }

  /// The Agent restarted with a new session: a loaded page would only get 401s now.
  func agentSessionChanged() {
    guard let webView else { return }
    if isVisible {
      pageReady = false
      webView.load(URLRequest(url: pageURL))
    } else {
      releaseWebView()
    }
  }

  // MARK: - Panel

  private func makePanel() -> SotyWidgetPanel {
    if let panel { return panel }
    let panel = SotyWidgetPanel(
      contentRect: NSRect(origin: .zero, size: contentSize),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: true)
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    // The page draws its own shadow and radius; a system shadow would outline the
    // transparent margin around the card.
    panel.hasShadow = false
    panel.isMovable = false
    panel.isReleasedWhenClosed = false
    panel.animationBehavior = .none
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
    self.panel = panel
    return panel
  }

  private func loadPageIfNeeded() {
    let panel = makePanel()
    guard webView == nil else { return }
    let configuration = WKWebViewConfiguration()
    // Nothing of the widget is kept on disk: every new web view gets a fresh session
    // from the /local redirect anyway.
    configuration.websiteDataStore = .nonPersistent()
    let proxy = SotyWidgetMessageProxy()
    proxy.owner = self
    configuration.userContentController.add(proxy, name: "soty")
    let webView = SotyWidgetWebView(
      frame: NSRect(origin: .zero, size: contentSize), configuration: configuration)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsMagnification = false
    webView.allowsBackForwardNavigationGestures = false
    // Transparent outside the card the page draws.
    webView.setValue(false, forKey: "drawsBackground")
    if #available(macOS 13.3, *) { webView.isInspectable = inspectable }
    webView.autoresizingMask = [.width, .height]
    panel.contentView = webView
    self.webView = webView
    pageReady = false
    webView.load(URLRequest(url: pageURL))
  }

  private func present(takeKey: Bool) {
    guard let panel else { return }
    presentWhenReady = nil
    panel.setFrame(targetFrame(for: contentSize), display: false)
    if !panel.isVisible {
      let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
      panel.alphaValue = reduceMotion ? 1 : 0
      if takeKey { panel.makeKeyAndOrderFront(nil) } else { panel.orderFrontRegardless() }
      if !reduceMotion {
        NSAnimationContext.runAnimationGroup { context in
          context.duration = 0.12
          context.timingFunction = CAMediaTimingFunction(name: .easeOut)
          panel.animator().alphaValue = 1
        }
      }
    } else if takeKey {
      panel.makeKey()
    }
    anchor()?.highlight(true)
    installMonitors()
    updatePassThrough()
    setPageMode(mode)
  }

  /// The page is opened in the agent's language; one that is open already is told of a change.
  func setLanguage(_ language: InterfaceLanguage) {
    self.language = language
    guard pageReady, let webView else { return }
    // `language` is one of two literals, never text from outside.
    webView.evaluateJavaScript(
      "window.sotyWidget?.setLanguage?.(\"\(language.rawValue)\")", completionHandler: nil)
  }

  private func setPageMode(_ mode: Mode) {
    guard pageReady, let webView else { return }
    // `mode` is one of two literals, never text from outside.
    webView.evaluateJavaScript("window.sotyWidget?.setMode(\"\(mode.rawValue)\")", completionHandler: nil)
  }

  /// The card under the icon, centred on it, inside the screen the icon is on; the window
  /// is the card grown by the gutter, which may hang past the screen edge (it is transparent).
  private func targetFrame(for size: NSSize) -> NSRect {
    let button = anchor()
    let buttonRect = iconRect()
    let screen =
      button?.window?.screen
      ?? buttonRect.flatMap { rect in NSScreen.screens.first { $0.frame.intersects(rect) } }
      ?? NSScreen.main
    guard let visible = screen?.visibleFrame else { return NSRect(origin: .zero, size: size) }
    let margin = Self.screenMargin
    let cardWidth = min(max(size.width - 2 * Gutter.inline, 1), visible.width - 2 * margin)
    let cardHeight = min(
      max(size.height - Gutter.top - Gutter.bottom, 1), visible.height - margin - Self.anchorGap)
    let cardTop = min(buttonRect.map { $0.minY } ?? visible.maxY, visible.maxY) - Self.anchorGap
    let midX = buttonRect?.midX ?? (visible.maxX - margin - cardWidth / 2)
    let cardX = min(max(midX - cardWidth / 2, visible.minX + margin), visible.maxX - margin - cardWidth)
    let cardY = max(cardTop - cardHeight, visible.minY + margin)
    // Round the card, not the window: the gutters are whole points, so both stay on the grid.
    return NSRect(
      x: cardX.rounded() - Gutter.inline,
      y: cardY.rounded() - Gutter.bottom,
      width: cardWidth.rounded() + 2 * Gutter.inline,
      height: cardHeight.rounded() + Gutter.top + Gutter.bottom)
  }

  /// The card inside a panel frame, in the same (screen) coordinates.
  private static func cardRect(in frame: NSRect) -> NSRect {
    NSRect(
      x: frame.minX + Gutter.inline,
      y: frame.minY + Gutter.bottom,
      width: max(frame.width - 2 * Gutter.inline, 0),
      height: max(frame.height - Gutter.top - Gutter.bottom, 0))
  }

  private func resize(to size: NSSize) {
    contentSize = size
    guard let panel else { return }
    if presentWhenReady != nil, pageReady {
      present(takeKey: presentWhenReady == true)
      return
    }
    guard panel.isVisible else { return }
    let frame = targetFrame(for: size)
    guard frame != panel.frame else { return }
    if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      panel.setFrame(frame, display: true)
    } else {
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.18
        context.timingFunction = CAMediaTimingFunction(name: .easeOut)
        panel.animator().setFrame(frame, display: true)
      }
    }
    // The card moved under a still pointer: judge against where it ends up.
    updatePassThrough(panelFrame: frame)
  }

  // MARK: - Dismissal

  private func installMonitors() {
    guard outsideClickMonitor == nil else { return }
    // Clicks in other apps: hide, never cancel anything. The icon is not «outside», though
    // its click can arrive here: macOS 26 draws the status item in another process. Hiding
    // on it would leave the click's own action to show the panel again.
    outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    ) { [weak self] _ in
      guard let self, !self.isOnIcon(NSEvent.mouseLocation) else { return }
      self.hide()
    }
    // Clicks in Soty's own windows other than the panel and the icon (the icon toggles).
    localClickMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    ) { [weak self] event in
      guard let self else { return event }
      if let panel = self.panel, event.window === panel {
        // The gutter is outside the card: a click that still lands there (the pointer
        // got there before pass-through caught up) hides and never reaches the page.
        let point = panel.convertPoint(toScreen: event.locationInWindow)
        guard !Self.cardRect(in: panel.frame).contains(point) else { return event }
        self.hide()
        return nil
      }
      if event.window !== self.anchor()?.window, !self.isOnIcon(NSEvent.mouseLocation) {
        self.hide()
      }
      return event
    }
    // Over the gutter the panel lets the pointer through to the window behind, so a click
    // there lands where the person sees it and the monitors above hide the panel.
    // Mouse-moved events go to the active app: the global monitor covers other apps,
    // the local one Soty's own windows and the panel itself.
    outsidePointerMonitor = NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { [weak self] _ in
      self?.updatePassThrough()
    }
    localPointerMonitor = NSEvent.addLocalMonitorForEvents(matching: .mouseMoved) { [weak self] event in
      self?.updatePassThrough()
      return event
    }
    keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self, event.keyCode == 53, event.window === self.panel else { return event }
      self.hide()
      return nil
    }
  }

  /// The icon's button in screen coordinates.
  private func iconRect() -> NSRect? {
    guard let button = anchor(), let window = button.window else { return nil }
    return window.convertToScreen(button.convert(button.bounds, to: nil))
  }

  private func isOnIcon(_ point: NSPoint) -> Bool {
    // One point wider: the pointer at the very top of the screen sits on the rect's far edge.
    iconRect()?.insetBy(dx: -1, dy: -1).contains(point) ?? false
  }

  private func removeMonitors() {
    for monitor in [
      outsideClickMonitor, localClickMonitor, keyMonitor, outsidePointerMonitor, localPointerMonitor,
    ].compactMap({ $0 }) {
      NSEvent.removeMonitor(monitor)
    }
    outsideClickMonitor = nil
    localClickMonitor = nil
    keyMonitor = nil
    outsidePointerMonitor = nil
    localPointerMonitor = nil
  }

  /// The panel takes the mouse only while the pointer is over the card.
  private func updatePassThrough(panelFrame frame: NSRect? = nil) {
    guard let panel, panel.isVisible else { return }
    let passes = !Self.cardRect(in: frame ?? panel.frame).contains(NSEvent.mouseLocation)
    if panel.ignoresMouseEvents != passes { panel.ignoresMouseEvents = passes }
  }

  private func scheduleRelease() {
    releaseWork?.cancel()
    guard webView != nil else { return }
    let work = DispatchWorkItem { [weak self] in self?.releaseWebView() }
    releaseWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.releaseDelay, execute: work)
  }

  private func releaseWebView() {
    releaseWork = nil
    guard !isVisible, presentWhenReady == nil, let webView else { return }
    webView.configuration.userContentController.removeScriptMessageHandler(forName: "soty")
    webView.stopLoading()
    webView.navigationDelegate = nil
    webView.uiDelegate = nil
    panel?.contentView = nil
    self.webView = nil
    panel = nil
    pageReady = false
  }

  // MARK: - Messages from the page

  fileprivate func receive(_ message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, isAgentOrigin(message.frameInfo.securityOrigin),
      let body = message.body as? [String: Any], let type = body["type"] as? String
    else { return }
    switch type {
    case "size":
      guard
        let width = (body["width"] as? NSNumber)?.doubleValue,
        let height = (body["height"] as? NSNumber)?.doubleValue,
        width.isFinite, height.isFinite, width > 0, height > 0
      else { return }
      resize(to: NSSize(width: min(width, 800), height: min(height, 2_000)))
    case "collapse":
      mode = .pill
    case "expand":
      mode = .list
    case "close":
      hide()
    default:
      break
    }
  }

  private func isAgentOrigin(_ origin: WKSecurityOrigin) -> Bool {
    origin.protocol == "http" && origin.host == agentHost && origin.port == agentPort
  }

  private func isAgentURL(_ url: URL?) -> Bool {
    guard let url else { return false }
    return url.scheme == "http" && url.host == agentHost && url.port == agentPort
  }

  // MARK: - WKNavigationDelegate / WKUIDelegate

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let url = navigationAction.request.url
    if isAgentURL(url) || url?.absoluteString == "about:blank" {
      decisionHandler(.allow)
      return
    }
    // The widget never leaves the Agent; a link the person clicks opens in their browser.
    if navigationAction.navigationType == .linkActivated, let url, ["http", "https"].contains(url.scheme ?? "") {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url, ["http", "https"].contains(url.scheme ?? "") {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView === self.webView else { return }
    pageReady = true
    if let language { setLanguage(language) }
    if isVisible { setPageMode(mode) }
    guard presentWhenReady != nil else { return }
    // The page reports its size right after its first layout; give it that moment so the
    // panel opens at the right size instead of jumping to it.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
      guard let self, let takeKey = self.presentWhenReady else { return }
      self.present(takeKey: takeKey)
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    loadFailed(webView)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    loadFailed(webView)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    if isVisible {
      pageReady = false
      webView.load(URLRequest(url: pageURL))
    } else {
      releaseWebView()
    }
  }

  private func loadFailed(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    hide()
    releaseWork?.cancel()
    releaseWebView()
    onLoadFailure?()
  }
}

/// WKUserContentController keeps its handlers strongly; this keeps the controller out of
/// that cycle so releasing the web view really releases it.
private final class SotyWidgetMessageProxy: NSObject, WKScriptMessageHandler {
  weak var owner: SotyWidgetController?

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    owner?.receive(message)
  }
}
