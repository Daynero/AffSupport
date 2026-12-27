import AppKit
import WebKit

// Compiled with ../../WidgetPanel.swift and ../../Words.swift by
// tests/widget-first-click.test.ts: a panel shown without the keyboard, as after a Finder
// action, and one click on the button in it. The panel is off the screen and the click is
// handed to it, so the pointer never moves.

final class Page: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  let panel = SotyWidgetPanel(
    contentRect: NSRect(x: -5_000, y: -5_000, width: 200, height: 100),
    styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)

  func open() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController.add(self, name: "soty")
    let webView = SotyWidgetWebView(
      frame: NSRect(x: 0, y: 0, width: 200, height: 100), configuration: configuration)
    webView.navigationDelegate = self
    panel.contentView = webView
    webView.loadHTMLString(
      """
      <body style="margin:0"><button style="width:200px;height:100px"
      onclick="webkit.messageHandlers.soty.postMessage('close')">x</button>
      """, baseURL: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    panel.orderFrontRegardless()
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.click() }
  }

  private func click() {
    guard !panel.isKeyWindow else { finish("FAILED the panel took the keyboard by itself") }
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      panel.sendEvent(
        NSEvent.mouseEvent(
          with: type, location: NSPoint(x: 100, y: 50), modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
          context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
      finish("FAILED the first click never reached the page")
    }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) { finish("ok") }
}

func finish(_ line: String) -> Never {
  print(line)
  exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let page = Page()
DispatchQueue.main.async { page.open() }
app.run()
