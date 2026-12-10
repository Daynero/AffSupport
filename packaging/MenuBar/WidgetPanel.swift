import AppKit
import WebKit

/// Borderless, so it would refuse key status by default; it takes it (Esc must reach it)
/// without activating Soty, because the panel is non-activating.
final class SotyWidgetPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

/// The floating progress widget under the menu-bar icon.
///
/// The page is the Agent's own `/local/widget`, reached through `/local?to=` like the
/// «Open Soty» item reaches `/local`: that redirect is what hands the page its session.
/// The page draws the card, its radius and its shadow; the panel is a transparent,
/// shadowless window that takes the size the page asks for and stays under the icon.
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

  private static let releaseDelay: TimeInterval = 60
  /// Until the page reports its own size: the list card's width in the approved mockup.
  private static let initialSize = NSSize(width: 340, height: 120)
  private static let screenMargin: CGFloat = 8
  /// Between the menu bar and the top of the panel; the page's own shadow margin adds to it.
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
  private(set) var mode: Mode = .list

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
    let webView = WKWebView(frame: NSRect(origin: .zero, size: contentSize), configuration: configuration)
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
    setPageMode(mode)
  }

  private func setPageMode(_ mode: Mode) {
    guard pageReady, let webView else { return }
    // `mode` is one of two literals, never text from outside.
    webView.evaluateJavaScript("window.sotyWidget?.setMode(\"\(mode.rawValue)\")", completionHandler: nil)
  }

  /// Under the icon, centred on it, inside the screen the icon is on.
  private func targetFrame(for size: NSSize) -> NSRect {
    let button = anchor()
    let buttonRect: NSRect? = button.flatMap { button in
      button.window.map { $0.convertToScreen(button.convert(button.bounds, to: nil)) }
    }
    let screen =
      button?.window?.screen
      ?? buttonRect.flatMap { rect in NSScreen.screens.first { $0.frame.intersects(rect) } }
      ?? NSScreen.main
    guard let visible = screen?.visibleFrame else { return NSRect(origin: .zero, size: size) }
    let margin = Self.screenMargin
    let width = min(max(size.width, 1), visible.width - 2 * margin)
    let height = min(max(size.height, 1), visible.height - margin - Self.anchorGap)
    let top = min(buttonRect.map { $0.minY } ?? visible.maxY, visible.maxY) - Self.anchorGap
    let midX = buttonRect?.midX ?? (visible.maxX - margin - width / 2)
    let x = min(max(midX - width / 2, visible.minX + margin), visible.maxX - margin - width)
    let y = max(top - height, visible.minY + margin)
    return NSRect(x: x.rounded(), y: y.rounded(), width: width.rounded(), height: height.rounded())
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
  }

  // MARK: - Dismissal

  private func installMonitors() {
    guard outsideClickMonitor == nil else { return }
    // Clicks in other apps: hide, never cancel anything.
    outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    ) { [weak self] _ in self?.hide() }
    // Clicks in Soty's own windows other than the panel and the icon (the icon toggles).
    localClickMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    ) { [weak self] event in
      guard let self else { return event }
      if event.window !== self.panel, event.window !== self.anchor()?.window { self.hide() }
      return event
    }
    keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self, event.keyCode == 53, event.window === self.panel else { return event }
      self.hide()
      return nil
    }
  }

  private func removeMonitors() {
    for monitor in [outsideClickMonitor, localClickMonitor, keyMonitor].compactMap({ $0 }) {
      NSEvent.removeMonitor(monitor)
    }
    outsideClickMonitor = nil
    localClickMonitor = nil
    keyMonitor = nil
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
