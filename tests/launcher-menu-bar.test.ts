import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The macOS menu bar: the «Обідок» icon and the floating widget panel. These are Swift
// sources compiled by the packaging scripts, so the contract is held as text here; the
// pictures themselves were compared pixel by pixel with the approved sheet
// (fleur/finder-transcribe/icons/variant-2-polished-sheet.png) when the port was made.
const launcher = readFileSync('packaging/Launcher.swift', 'utf8');
const icon = readFileSync('packaging/MenuBar/ObidokIcon.swift', 'utf8');
const statusIcon = readFileSync('packaging/MenuBar/ObidokStatusIcon.swift', 'utf8');
const widget = readFileSync('packaging/MenuBar/WidgetPanel.swift', 'utf8');
const compiler = readFileSync('scripts/compile-native-launcher.sh', 'utf8');
const tokens = readFileSync('apps/web/src/styles/tokens.css', 'utf8');
const widgetSheet = readFileSync('apps/web/src/styles/widget.css', 'utf8');

function between(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from, `missing ${start}`).toBeGreaterThanOrEqual(0);
  expect(to, `missing ${end}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('menu-bar icon «Обідок»', () => {
  it('is compiled into the launcher with WebKit for the widget', () => {
    expect(compiler).toContain('packaging/MenuBar/*.swift');
    expect(compiler).toContain('-framework WebKit');
    expect(launcher).not.toContain('honeycombStatusImage');
    expect(launcher).not.toContain('equalizer');
    // A failure is the red dot now, not a system triangle that replaced the mark.
    expect(launcher).not.toContain('exclamationmark.triangle');
  });

  it('keeps the approved geometry of the drawing source', () => {
    // icons/src/v2p.js: VG = { cx: 9, cy: 9, R: 7.05, r: 1.35, rim: 1.4, arc: 1.9, glyph: 0.83 }
    for (const constant of [
      'cx: CGFloat = 9',
      'cy: CGFloat = 9',
      'hexRadius: CGFloat = 7.05',
      'hexRounding: CGFloat = 1.35',
      'rimWidth: CGFloat = 1.4',
      'arcWidth: CGFloat = 1.9',
      'glyphScale: CGFloat = 0.83'
    ]) {
      expect(icon).toContain(constant);
    }
    // Faded track: 0.34 in the vector, 0.4 (102/255) in the pixel bitmap.
    expect(icon).toContain('fadedAlpha: 0.34');
    expect(icon).toContain('tb[i * 4 + 3] = 102');
    // Comet: length and speed per load level, 4/6/8 frames a second.
    expect(icon).toContain('[0.2, 0.34, 0.5][level - 1]');
    expect(icon).toContain('[0.35, 0.5, 0.75][level - 1]');
    expect(icon).toContain('static let loadFPS = [4, 6, 8]');
    // Error dot and its knock-out ring.
    expect(icon).toContain('CGPoint(x: 14.9, y: 3.45)');
    expect(icon).toContain('let radius: CGFloat = 2.45');
    expect(icon).toContain('let gap: CGFloat = 1.05');
    // @1x pixel boxes: 18 px menu bar, 16 px menu item.
    expect(icon).toContain('PixelBox(size: 18, x0: 2, y0: 1, width: 14, height: 16, rim: 1)');
    expect(icon).toContain('PixelBox(size: 16, x0: 1, y0: 0, width: 14, height: 16, rim: 1)');
    // Both representations go into one 18 pt image: the bitmap for 1x, the vector for 2x.
    const assembly = between(icon, 'static func statusImages', '\n  }\n');
    expect(assembly).toContain('bitmap(state, box: .menuBar');
    expect(assembly).toContain('vector(state, pixels: 36');
  });

  it('takes its colours from the design tokens', () => {
    for (const token of [
      '--honey-600: #d98508',
      '--color-primary-solid: #ffb51b',
      '--color-error-solid: #b42318',
      '--color-error-solid: #f4776a'
    ]) {
      expect(tokens).toContain(token);
    }
    expect(icon).toContain('rgb(0xd9, 0x85, 0x08)');
    expect(icon).toContain('rgb(0xff, 0xb5, 0x1b)');
    expect(icon).toContain('rgb(0xb4, 0x23, 0x18)');
    expect(icon).toContain('rgb(0xf4, 0x77, 0x6a)');
  });

  it('draws a template layer and an appearance-aware colour layer', () => {
    expect(statusIcon).toContain('button.image = template');
    expect(statusIcon).toContain('overlay.image = colour');
    expect(statusIcon).toContain('button.cell?.imageRect(forBounds: button.bounds)');
    expect(statusIcon).toContain('observe(\\.effectiveAppearance');
    expect(statusIcon).toContain('bestMatch(from: [.aqua, .darkAqua])');
    // The colour layer must not swallow clicks meant for the button.
    expect(statusIcon).toContain('override func hitTest(_ point: NSPoint) -> NSView? { nil }');
    // Frames are cached per state and appearance.
    expect(statusIcon).toContain('let key = CacheKey(state: state, dark: dark)');
  });

  it('animates only while it moves and schedules nothing at rest', () => {
    const schedule = between(
      statusIcon,
      'private func scheduleAnimation()',
      'private func advance()'
    );
    expect(schedule).toContain('timer?.invalidate()');
    expect(schedule).toContain('guard fps > 0 else { return }');
    expect(schedule).toContain('accessibilityDisplayShouldReduceMotion');
    const fps = between(icon, 'var framesPerSecond: Int {', 'var period: Int {');
    expect(fps).toContain('case .load: return ObidokState.loadFPS[level - 1]');
    expect(fps).toContain('case .task(.catalog): return 4');
    expect(fps).toContain('default: return 0');
  });

  it('reads its state from /health and /native/activity', () => {
    const state = between(
      launcher,
      'private func currentIconState()',
      'private func refreshStatusIcon()'
    );
    expect(state).toContain('lastFinderFailure != nil || activityPicture.failed');
    expect(state).toContain('state.offline = true');
    expect(state).toContain('.task(obidokTask(forActivityKind: current.kind))');
    // /health has only `busy`: the level is counted from known work.
    expect(state).toContain('activityPicture.queued + (agentBusy ? 1 : 0)');
    expect(state).toContain('.load(units >= 4 ? 3 : units >= 2 ? 2 : 1)');
    const health = between(launcher, 'private func checkBusyState()', 'private func setAgentBusy');
    expect(health).toContain('self.healthMisses >= 2');
    expect(health).toContain('self.refreshActivityIfNeeded()');
    const feed = between(
      launcher,
      'private func refreshActivityIfNeeded()',
      'private func applyActivityPicture'
    );
    expect(feed).toContain('nativeFinderRequest("native/activity", method: "GET"');
    expect(feed).toContain('agentBusy || !activityPicture.empty');
    // A feed failure clears with the feed; a refusal that never reached it stays.
    const picture = between(
      launcher,
      'private func applyActivityPicture',
      'private func currentIconState'
    );
    expect(picture).toContain('lastFinderFailureFromFeed, !activityPicture.failed');
    expect(launcher).toContain('fromFeed: !finderPollUsesLegacyFeed');
  });
});

describe('menu-bar widget panel', () => {
  it('opens the widget on left click and the menu on right or control click', () => {
    const install = between(
      launcher,
      'private func installMenuBarItem()',
      'private func showUpdateStatus'
    );
    expect(install).toContain('button.sendAction(on: [.leftMouseUp, .rightMouseUp])');
    expect(install).toContain('button.action = #selector(statusItemClicked(_:))');
    expect(install).not.toContain('item.menu = menu');
    const click = between(
      launcher,
      '@objc private func statusItemClicked',
      'private func showStatusMenu'
    );
    expect(click).toContain('event?.type == .rightMouseUp');
    expect(click).toContain('event?.modifierFlags.contains(.control) == true');
    expect(click).toContain('widget.toggleFromIcon()');
    const menu = between(
      launcher,
      'private func showStatusMenu()',
      '  private func showUpdateStatus'
    );
    expect(menu).toContain('statusItem.menu = statusMenu');
    expect(menu).toContain('statusItem.button?.performClick(nil)');
    expect(menu).toContain('statusItem.menu = nil');
  });

  it('shows itself when the Agent accepts a Finder action', () => {
    const send = between(
      launcher,
      'private func sendFinderAction',
      'private func sendLegacyImageConversion'
    );
    const accepted = between(send, 'if let accepted, !accepted.items.isEmpty {', 'return\n');
    expect(accepted).toContain('self.widget.show(fromIcon: false)');
  });

  it('does not call a lost answer a refusal: it shows the widget and reads the feed', () => {
    const send = between(
      launcher,
      'private func sendFinderAction',
      'private func confirmFinderAction'
    );
    expect(send).toContain('"native/actions", method: "POST", timeout: finderActionTimeout');
    expect(
      Number(/finderActionTimeout: TimeInterval = (\d+)/u.exec(launcher)?.[1])
    ).toBeGreaterThan(30);
    const lost = between(send, 'if finderAnswerWasLost(requestError) {', 'return\n');
    expect(lost).toContain('self.widget.show(fromIcon: false)');
    expect(lost).toContain('self.confirmFinderAction(action');
    expect(lost).not.toContain('showFinderActionFailure');
    expect(send.indexOf('if finderAnswerWasLost')).toBeLessThan(
      send.indexOf('finderRejectionMessage(')
    );
    const check = between(launcher, 'private func finderAnswerWasLost', '\n}\n');
    expect(check).toContain('.timedOut');
    // A connection never made reached nobody: that one stays a failure.
    expect(check).not.toContain('cannotConnectToHost');
  });

  it('leaves a click on its own icon to the toggle, so a second click hides the panel', () => {
    const monitors = between(
      widget,
      'private func installMonitors()',
      'private func removeMonitors()'
    );
    const global = between(monitors, 'outsideClickMonitor =', 'localClickMonitor =');
    const local = between(monitors, 'localClickMonitor =', 'outsidePointerMonitor =');
    for (const monitor of [global, local]) {
      expect(monitor).toContain('!self.isOnIcon(NSEvent.mouseLocation)');
    }
    expect(widget).toContain('window.convertToScreen(button.convert(button.bounds, to: nil))');
  });

  it('hosts /local/widget through the same /local session redirect as «Open Soty»', () => {
    expect(widget).toContain('agentBaseURL.appendingPathComponent("local")');
    expect(widget).toContain('URLQueryItem(name: "to", value: "/local/widget")');
    expect(
      between(launcher, 'private func beginBusyMonitoring()', 'private func scheduleBusyPoll()')
    ).toContain('widget.agentSessionChanged()');
    // Only the Agent's own origin may talk to the shell or be navigated to.
    expect(widget).toContain('isAgentOrigin(message.frameInfo.securityOrigin)');
    expect(widget).toContain('decisionHandler(.cancel)');
  });

  it('is a transparent non-activating floating panel without a system shadow', () => {
    expect(widget).toContain('styleMask: [.borderless, .nonactivatingPanel]');
    expect(widget).toContain('panel.isFloatingPanel = true');
    expect(widget).toContain('panel.backgroundColor = .clear');
    expect(widget).toContain('panel.isOpaque = false');
    expect(widget).toContain('panel.hasShadow = false');
    expect(widget).toContain('webView.setValue(false, forKey: "drawsBackground")');
    expect(widget).toContain('override var canBecomeKey: Bool { true }');
  });

  it('speaks the page bridge of the contract', () => {
    expect(widget).toContain('configuration.userContentController.add(proxy, name: "soty")');
    for (const type of ['"size"', '"collapse"', '"expand"', '"close"']) {
      expect(widget).toContain(`case ${type}:`);
    }
    expect(widget).toContain('window.sotyWidget?.setMode(');
    expect(widget).toContain('case list');
    expect(widget).toContain('case pill');
  });

  it('stays under the icon, inside the screen, and animates only without Reduce Motion', () => {
    const frame = between(widget, 'private func targetFrame', 'private func resize');
    // The icon's screen rectangle comes from the one shared helper (also used by the
    // outside-click monitors), which converts the button's bounds to screen coordinates.
    expect(frame).toContain('let buttonRect = iconRect()');
    expect(between(widget, 'private func iconRect()', 'private func isOnIcon')).toContain(
      'window.convertToScreen(button.convert(button.bounds, to: nil))'
    );
    expect(frame).toContain('buttonRect.map { $0.minY }');
    expect(frame).toContain('buttonRect?.midX');
    expect(frame).toContain('visibleFrame');
    // Placed and clamped by the card; the window is the card grown by the gutter.
    expect(frame).toContain('size.width - 2 * Gutter.inline');
    expect(frame).toContain('size.height - Gutter.top - Gutter.bottom');
    expect(frame).toContain('midX - cardWidth / 2');
    expect(frame).toContain('visible.minX + margin), visible.maxX - margin - cardWidth');
    expect(frame).toContain('cardTop - cardHeight, visible.minY + margin');
    expect(frame).toContain('x: cardX.rounded() - Gutter.inline');
    expect(frame).toContain('y: cardY.rounded() - Gutter.bottom');
    const resize = between(widget, 'private func resize', '// MARK: - Dismissal');
    expect(resize).toContain('accessibilityDisplayShouldReduceMotion');
    expect(resize).toContain('panel.animator().setFrame(frame, display: true)');
  });

  // The page reports its size with a transparent gutter around the card (for the card's
  // shadow), so the shell must know the same three numbers. The tokens live in the web
  // app and reach this branch with the widget page; until then there is nothing to compare.
  const gutterToken = (name: string) =>
    new RegExp(`--widget-gutter-${name}:\\s*(\\d+(?:\\.\\d+)?)px`, 'u').exec(widgetSheet)?.[1];
  const gutterNames = ['top', 'inline', 'bottom'] as const;
  it.skipIf(gutterNames.some(name => gutterToken(name) === undefined))(
    'keeps its gutter equal to the widget page tokens',
    () => {
      const gutter = between(widget, 'enum Gutter {', '}');
      for (const name of gutterNames) {
        const swift = new RegExp(`static let ${name}: CGFloat = (\\d+(?:\\.\\d+)?)\\n`, 'u').exec(
          gutter
        )?.[1];
        expect(swift, `Swift Gutter.${name}`).toBeDefined();
        expect(Number(swift), `--widget-gutter-${name}`).toBe(Number(gutterToken(name)));
      }
    }
  );

  it('lets a click in the gutter through and hides, never handing it to the page', () => {
    const monitors = between(
      widget,
      'private func installMonitors()',
      'private func removeMonitors()'
    );
    // A click the panel still receives over the gutter hides it and is dropped.
    const local = between(monitors, 'localClickMonitor =', 'outsidePointerMonitor =');
    expect(local).toContain('panel.convertPoint(toScreen: event.locationInWindow)');
    expect(local).toContain('Self.cardRect(in: panel.frame).contains(point)');
    expect(local).toMatch(/self\.hide\(\)\s+return nil/u);
    // Otherwise the pointer over the gutter passes to the window behind.
    expect(monitors).toContain('NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved)');
    expect(monitors).toContain('NSEvent.addLocalMonitorForEvents(matching: .mouseMoved)');
    const passThrough = between(widget, 'private func updatePassThrough', '\n  }\n');
    expect(passThrough).toContain(
      '!Self.cardRect(in: frame ?? panel.frame).contains(NSEvent.mouseLocation)'
    );
    expect(passThrough).toContain('panel.ignoresMouseEvents = passes');
    const remove = between(
      widget,
      'private func removeMonitors()',
      'private func updatePassThrough'
    );
    expect(remove).toContain('outsidePointerMonitor = nil');
    expect(remove).toContain('localPointerMonitor = nil');
  });

  it('hides on Esc or a click outside, never cancelling work', () => {
    const monitors = between(
      widget,
      'private func installMonitors()',
      'private func removeMonitors()'
    );
    expect(monitors).toContain('NSEvent.addGlobalMonitorForEvents');
    expect(monitors).toContain('event.keyCode == 53');
    expect(monitors).toContain('self.hide()');
    expect(widget).not.toMatch(/cancel-all|finish-after-current/u);
  });

  it('makes its web view on first show and releases it 60 s after hiding', () => {
    expect(widget).toContain('private static let releaseDelay: TimeInterval = 60');
    const release = between(
      widget,
      'private func releaseWebView()',
      '// MARK: - Messages from the page'
    );
    expect(release).toContain('removeScriptMessageHandler(forName: "soty")');
    expect(release).toContain('self.webView = nil');
    // The handler holds the controller weakly, or the web view would never be freed.
    expect(widget).toContain('weak var owner: SotyWidgetController?');
  });
});

describe('Finder action refused until the person signs in', () => {
  it('tells 403 ENTITLEMENT_REQUIRED apart from every other refusal', () => {
    const check = between(launcher, 'private func entitlementRefusal', '\n}\n');
    expect(check).toContain('status == 403');
    expect(check).toContain('refusal.error == "ENTITLEMENT_REQUIRED"');
    const send = between(
      launcher,
      'private func sendFinderAction',
      'private func sendLegacyImageConversion'
    );
    expect(send).toContain(
      'requestError == nil ? entitlementRefusal(status: status, body: data) : nil'
    );
    // Handled before the widget would show and before the generic failure.
    const branch = between(send, 'if let signInNeeded {', 'return\n');
    expect(branch).toContain('self.showSignInNeeded(reason: signInNeeded.reason)');
    expect(branch).not.toContain('widget.show');
    expect(send.indexOf('if let signInNeeded {')).toBeLessThan(
      send.indexOf('self.widget.show(fromIcon: false)')
    );
    expect(send.indexOf('if let signInNeeded {')).toBeLessThan(
      send.indexOf('finderRejectionMessage(')
    );
  });

  it('says one short sentence in Ukrainian or English and opens Soty like «Open Soty»', () => {
    const message = between(launcher, 'private func signInMessage', '\n}\n');
    expect(message).toContain('Locale.preferredLanguages');
    expect(message).toContain('hasPrefix("uk")');
    // Only a proven «nobody is signed in» says to sign in; a person who is signed in, or an
    // Agent too old to give the reason, is asked to confirm it. A subscription never comes up.
    const missing = between(message, 'if reason == "missing" {', '\n  }\n');
    expect(missing).toContain('"Увійдіть у Soty, це безкоштовно"');
    expect(missing).toContain('"Sign in to Soty, it’s free"');
    const confirm = message.slice(message.indexOf(missing) + missing.length);
    expect(confirm).toContain('"Відкрийте Soty, щоб підтвердити вхід, і спробуйте ще раз"');
    expect(confirm).toContain('"Open Soty to confirm your sign-in, then try again"');
    expect(launcher).not.toMatch(/Потрібна підписка|subscription required/iu);
    const show = between(
      launcher,
      'private func showSignInNeeded(reason: String?)',
      '@objc private func showFinderFailureDetails'
    );
    // The launcher's notice: the red dot and the menu item, here worded as the sentence itself.
    expect(show).toContain('showFinderActionFailure(message, headline: message)');
    expect(show).toContain('openInterface()');
    expect(show).not.toContain('widget');
    expect(between(launcher, 'private func openInterfaceIfAsked()', '\n  }\n')).toContain(
      'agentBaseURL.appendingPathComponent("local")'
    );
    const details = between(
      launcher,
      '@objc private func showFinderFailureDetails',
      'private func updateFinderIntegrationItem'
    );
    expect(details).toContain('lastFinderFailureHeadline ?? "Finder action failed"');
  });
});
