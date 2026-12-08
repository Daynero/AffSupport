// Soty release progress for FocusBar. Copied in by tools/release-monitor/focusbar/sync.sh
// from the AffSupport repository; edit it there, not in FocusBar.
import AppKit
import ReleaseStatusCore
import SwiftUI
import UserNotifications

/// What happened to each notification, for when one does not arrive:
/// `~/Library/Application Support/FocusBar/notify.log`, kept under 256 KB.
enum NotifyLog {
    static let url = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
        .appendingPathComponent("FocusBar/notify.log")
    static func write(_ line: String) {
        let text = ISO8601DateFormatter().string(from:Date()) + " " + line + "\n"
        let fm = FileManager.default
        try? fm.createDirectory(at:url.deletingLastPathComponent(),withIntermediateDirectories:true)
        if let size = (try? fm.attributesOfItem(atPath:url.path))?[.size] as? Int, size > 256*1024 {
            try? fm.removeItem(at:url)
        }
        if let handle = try? FileHandle(forWritingTo:url) {
            handle.seekToEndOfFile(); handle.write(Data(text.utf8)); try? handle.close()
        } else {
            try? Data(text.utf8).write(to:url)
        }
    }
    static func describe(_ s: UNNotificationSettings) -> String {
        "authorization=\(name(s.authorizationStatus)) alert=\(name(s.alertSetting)) sound=\(name(s.soundSetting)) center=\(name(s.notificationCenterSetting)) style=\(s.alertStyle.rawValue)"
    }
    static func name(_ s: UNAuthorizationStatus) -> String {
        switch s {
        case .notDetermined: return "notDetermined"
        case .denied: return "denied"
        case .authorized: return "authorized"
        case .provisional: return "provisional"
        default: return "other(\(s.rawValue))"
        }
    }
    static func name(_ s: UNNotificationSetting) -> String {
        switch s {
        case .notSupported: return "notSupported"
        case .disabled: return "disabled"
        case .enabled: return "enabled"
        default: return "other(\(s.rawValue))"
        }
    }
}

/// Watches the Soty release runner's files. Reads only: it starts, stops and
/// writes nothing of the release.
final class ReleaseWatch: ObservableObject {
    @Published private(set) var status: ReleaseStatus?
    @Published private(set) var now = Date()
    /// macOS will not show FocusBar's notifications: the card says so, and
    /// loud news gets a sound instead.
    @Published private(set) var notificationsOff = false
    /// Loud news nobody has looked at yet: the card pulses until hovered.
    @Published private(set) var flashing = false
    var changed: (() -> Void)?
    private let engine = MonitorEngine(locator:RunLocator(roots:RunLocator.configuredRoots()))
    private let queue = DispatchQueue(label:"focusbar.release",qos:.utility)
    private var timer: Timer?
    private var reading = false
    private var dismissed: String?
    private var seen = Set(UserDefaults.standard.stringArray(forKey:"releaseShownNotices") ?? [])
    private var authorization = UNAuthorizationStatus.notDetermined
    private var asking = false
    private var held: [Notice] = []
    private var lastSettings = Date.distantPast
    private var lastScan = Date.distantPast
    private var lastSettingsLine = ""
    /// The run the last scan of the roots found worth a card; touched only from `queue`.
    private var scanned: URL?

    func start() {
        checkSettings()
        poll()
        timer = Timer(timeInterval:5,repeats:true) { [weak self] _ in self?.poll() }
        timer?.tolerance = 1; RunLoop.main.add(timer!,forMode:.common)
    }
    /// Hides the card until the release moves to another phase.
    func dismiss() {
        guard let status else { return }
        dismissed = Self.key(status); self.status = nil; flashing = false; changed?()
    }
    func seenFlash() { flashing = false }
    private static func key(_ s: ReleaseStatus) -> String { s.runId + ":" + s.phase.rawValue }

    /// Each poll reads the run the runner's pointer names (one small file in
    /// Application Support, then that run). Only with no pointer are the
    /// runner roots listed, at most once a minute: they live on a removable
    /// disk. All of it off the main thread; a read stuck on the disk or on a
    /// macOS permission question leaves the card as it was and FocusBar responsive.
    private func poll() {
        guard !reading else { return }
        reading = true
        let scan = Date().timeIntervalSince(lastScan) >= 60
        queue.async { [weak self] in
            guard let self else { return }
            let now = Date()
            var found: MonitorEngine.Reading?
            if let pointed = self.engine.locator.globalPointedDirectory(now:now) {
                found = self.engine.read(directory:pointed,now:now,historyEvery:600)
            } else if scan {
                found = self.engine.locator.current().map { self.engine.read(directory:$0,now:now,historyEvery:600) }
                // Between scans only a run worth a card is read again.
                self.scanned = found.flatMap { ReleaseCard.shows($0.status,now:now) ? $0.status.directory : nil }
            } else if let scanned = self.scanned {
                found = self.engine.read(directory:scanned,now:now,historyEvery:600)
            }
            DispatchQueue.main.async {
                if scan { self.lastScan = now }
                self.reading = false
                self.now = now
                var shown = found.map(\.status).flatMap { ReleaseCard.shows($0,now:now) ? $0 : nil }
                if let s = shown, Self.key(s) == self.dismissed { shown = nil }
                // The first card of a release is the moment to ask for notifications, once.
                if shown != nil, self.status == nil, self.authorization == .notDetermined { self.ask() }
                if shown != self.status { self.status = shown; self.changed?() }
                if let found, ReleaseCard.shows(found.status,now:now) {
                    self.notify(Notices.facts(found.status,events:found.files.events,now:now),now:now)
                }
                if now.timeIntervalSince(self.lastSettings) > 60 { self.checkSettings() }
            }
        }
    }
    private func checkSettings() {
        lastSettings = Date()
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let line = NotifyLog.describe(settings)
            DispatchQueue.main.async {
                if line != self.lastSettingsLine { NotifyLog.write("settings " + line); self.lastSettingsLine = line }
                self.authorization = settings.authorizationStatus
                self.notificationsOff = !Self.allowed(settings.authorizationStatus)
                    || settings.alertSetting == .disabled
            }
        }
    }
    private static func allowed(_ status: UNAuthorizationStatus) -> Bool { status == .authorized || status == .provisional }
    private func ask() {
        guard !asking else { return }
        asking = true
        NotifyLog.write("ask bundle=\(Bundle.main.bundleIdentifier ?? "none") main=\(Thread.isMainThread)")
        // An accessory app's question can go unseen while another app is in front.
        NSApp.activate(ignoringOtherApps:true)
        UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound]) { granted,error in
            NotifyLog.write("ask granted=\(granted) error=\(error.map { String(describing:$0) } ?? "none")")
            DispatchQueue.main.async {
                self.asking = false
                self.authorization = granted ? .authorized : .denied
                self.notificationsOff = !granted
                self.checkSettings()
                let waiting = self.held; self.held = []
                for notice in waiting { self.deliver(notice) }
            }
        }
    }
    private func notify(_ facts: [Notice], now: Date) {
        let due = Notices.due(facts,seen:&seen,now:now)
        UserDefaults.standard.set(Array(seen.sorted().suffix(2000)),forKey:"releaseShownNotices")
        for notice in due {
            if notice.isLoud {
                flashing = true
                // Loud news brings back a card that was put away.
                if dismissed != nil { dismissed = nil }
            }
            // Asked and not answered yet: deliver when the answer comes.
            if authorization == .notDetermined {
                NotifyLog.write("hold \(notice.key) until the answer"); held.append(notice); ask()
            } else { deliver(notice) }
        }
    }
    private func deliver(_ notice: Notice) {
        guard Self.allowed(authorization), !notificationsOff else {
            NotifyLog.write("fallback \(notice.key) loud=\(notice.isLoud) authorization=\(NotifyLog.name(authorization))")
            if notice.isLoud { NSSound(named:"Glass")?.play() }
            return
        }
        let content = UNMutableNotificationContent()
        content.title = notice.title; content.body = notice.body
        if notice.isLoud { content.sound = .default }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:notice.key,content:content,trigger:nil)) { error in
            NotifyLog.write("post \(notice.key) error=\(error.map { String(describing:$0) } ?? "none")")
            // Refused after all (turned off since the last check): fall back.
            if error != nil, notice.isLoud { DispatchQueue.main.async { NSSound(named:"Glass")?.play() } }
        }
    }
}

/// A second card under the FocusBar widget, in the widget's own look, there
/// only while a release runs and for half an hour after it ends. With no
/// release the widget is exactly as it was: nothing of it changes.
final class ReleaseDock {
    let watch = ReleaseWatch()
    private let anchor: NSWindow
    private let panel: Panel
    static let height: CGFloat = 112
    /// One more line while the auto-update qualification has something to say.
    static func height(_ s: ReleaseStatus?) -> CGFloat { s?.qualification == nil ? height : height + 20 }
    static let gap: CGFloat = 8

    init(anchor: NSWindow) {
        self.anchor = anchor
        panel = Panel(contentRect:NSRect(x:0,y:0,width:370,height:Self.height),styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true
        panel.level = .floating; panel.isFloatingPanel = true; panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.stationary]
        let host = NSHostingView(rootView:ReleaseHost(watch:watch))
        host.sizingOptions = []
        panel.contentView = host
    }
    func start() {
        watch.changed = { [weak self] in self?.place() }
        for name in [NSWindow.didMoveNotification,NSWindow.didResizeNotification] {
            NotificationCenter.default.addObserver(forName:name,object:anchor,queue:.main) { [weak self] _ in self?.place() }
        }
        watch.start()
    }
    /// Under the widget, as wide as it; above it when there is no room below.
    func place() {
        guard watch.status != nil else { panel.orderOut(nil); return }
        let a = anchor.frame
        let screen = NSScreen.screens.first { $0.frame.intersects(a) } ?? NSScreen.main
        let bottom = screen?.visibleFrame.minY ?? 0
        let h = Self.height(watch.status)
        let y = a.minY - Self.gap - h >= bottom ? a.minY - Self.gap - h : a.maxY + Self.gap
        panel.setFrame(NSRect(x:a.minX,y:y,width:max(240,a.width),height:h),display:true)
        panel.alphaValue = UserDefaults.standard.double(forKey:"opacity")
        panel.orderFrontRegardless()
    }
}

struct ReleaseHost: View {
    @ObservedObject var watch: ReleaseWatch
    var body: some View {
        if let s = watch.status {
            ReleaseCard(status:s,now:watch.now,hide:{ watch.dismiss() },flashing:watch.flashing,
                        notificationsOff:watch.notificationsOff,seen:{ watch.seenFlash() })
        }
    }
}

struct ReleaseCard: View {
    let status: ReleaseStatus
    let now: Date
    var hide: (() -> Void)?
    var flashing = false
    var notificationsOff = false
    var seen: (() -> Void)?
    /// For `--render-release`: a material has nothing behind it offscreen.
    var solid = false
    @State private var pulse = false
    @Environment(\.colorScheme) private var scheme
    @AppStorage("accent") private var accent = 0
    @State private var hover = false

    /// Live, or finished less than half an hour ago; or its qualification
    /// still runs, or ended less than half an hour ago (it outlives the release).
    static func shows(_ s: ReleaseStatus, now: Date) -> Bool {
        if let q = s.qualification {
            if q.isActive { return true }
            if let end = q.endedAt, now.timeIntervalSince(end) < 30*60 { return true }
        }
        if s.isFinished { return s.finishedAt.map { now.timeIntervalSince($0) < 30*60 } ?? false }
        guard let last = s.lastSignalAt ?? s.startedAt else { return false }
        return now.timeIntervalSince(last) < 12*3600
    }

    var body: some View {
        let s = status, color = tint
        VStack(alignment:.leading,spacing:3) {
            HStack(alignment:.firstTextBaseline) {
                Text("Реліз " + (s.version ?? "") + " → " + s.targetLabel)
                    .font(.system(size:16,weight:.semibold)).lineLimit(1)
                Spacer(minLength:4)
                if notificationsOff {
                    Button { NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.focusbar.desktop")!) } label: {
                        Image(systemName:"bell.slash").foregroundStyle(.orange)
                    }.buttonStyle(.plain)
                    .help("Сповіщення FocusBar вимкнені, тож вердикт прийде лише звуком. Натисни, щоб увімкнути їх у Параметрах.")
                }
                VStack(alignment:.trailing,spacing:2) {
                    Text(big).font(.system(size:20,weight:.medium,design:.rounded)).monospacedDigit().fixedSize()
                    Text(small).font(.system(size:10)).monospacedDigit().fixedSize()
                        .foregroundStyle(s.overrun && !s.isFinished ? Color.orange : .secondary)
                }.help(finishHelp)
            }.frame(minHeight:30)
            ReleaseTrack(progress:Double(s.percent)/100,color:color).frame(height:18)
            HStack(spacing:4) {
                HStack(spacing:6) {
                    if hover, let hide {
                        Button(action:hide) { Image(systemName:"arrow.up.to.line.compact") }
                            .buttonStyle(.plain).help("Сховати до наступної зміни")
                    }
                    Text(stage).lineLimit(1).foregroundStyle(alarm ? color : .secondary).help(stageHelp)
                    Spacer()
                    if !s.isFinished, !alarm { Text("\(s.percent)%").foregroundStyle(color) }
                    Spacer(minLength:0)
                }.font(.caption).frame(height:20)
                if let chip { VerdictChip(text:chip.text,color:chip.color).help(chip.help) }
            }
            if let q = s.qualification {
                Label(Wording.qualification(q),systemImage:"checkmark.shield")
                    .font(.caption).lineLimit(1).frame(height:17)
                    .foregroundStyle(q.isAlarm ? Color.red : q.outcome == .needsPackages ? Color.orange : q.outcome == .recorded ? color : .secondary)
                    .help(Wording.qualificationDetail(q))
            }
        }
        .padding(.horizontal,15)
        .frame(maxWidth:.infinity,maxHeight:.infinity)
        .background(solid ? AnyShapeStyle(Color(white:scheme == .dark ? 0.15 : 0.93)) : AnyShapeStyle(.regularMaterial),in:RoundedRectangle(cornerRadius:16))
        .background(LinearGradient(colors:[color.opacity(0.15),color.opacity(0.015)],startPoint:.topLeading,endPoint:.bottomTrailing),in:RoundedRectangle(cornerRadius:16))
        .overlay(RoundedRectangle(cornerRadius:16).strokeBorder(LinearGradient(colors:[color.opacity(0.42),Color.primary.opacity(0.10)],startPoint:.topLeading,endPoint:.bottomTrailing)))
        .overlay(RoundedRectangle(cornerRadius:16).strokeBorder(color,lineWidth:2.5).opacity(flashing ? (pulse ? 0.95 : 0.2) : 0))
        .onAppear { withAnimation(.easeInOut(duration:0.9).repeatForever(autoreverses:true)) { pulse = true } }
        .contentShape(Rectangle()).onHover { hover = $0; if $0 { seen?() } }
        .simultaneousGesture(TapGesture(count:2).onEnded { NSWorkspace.shared.open(s.directory) })
    }

    /// FocusBar's own accent while the release runs; red, orange or grey when it does not.
    private var tint: Color {
        switch status.phase {
        case .attention: return .red
        case .stalled, .repairing: return .orange
        case .cancelled: return .secondary
        default:
            if status.verdictSaysStay { return .red }
            return accent == 0 || !accents.indices.contains(accent)
                ? (scheme == .dark ? Color(red:0.24,green:0.80,blue:0.59) : Color(red:0.05,green:0.49,blue:0.33)) : accents[accent]
        }
    }
    private var alarm: Bool { [.attention,.stalled].contains(status.phase) || status.verdictSaysStay }

    private var big: String {
        let s = status
        if s.isFinished { return s.finishedAt.map(clockText) ?? "" }
        guard let rest = s.remainingSeconds else { return "" }
        return rest < 5*60 ? "< 5 хв" : "≈ " + Wording.duration(rest)
    }
    private var small: String {
        let s = status
        switch s.phase {
        case .completed, .cancelled:
            guard let start = s.startedAt, let end = s.finishedAt else { return "" }
            return "Тривало " + Wording.duration(end.timeIntervalSince(start))
        case .attention, .stalled: return "після виправлення"
        default:
            if s.overrun { return "Довше, ніж зазвичай" }
            return s.remainingSeconds.map { "Готово ≈ " + clockText(now.addingTimeInterval($0)) } ?? ""
        }
    }
    private var finishHelp: String {
        guard let start = status.startedAt else { return "" }
        return "Почато о " + clockText(start) + " · " + String(status.percent) + " % очікуваного часу"
    }
    private var stage: String {
        let s = status
        if s.phase == .completed { return "Усі \(s.stepCount) етапів пройдено" }
        // In red the reason alone, short enough to fit; the stage is in the tooltip.
        if s.phase == .attention || s.phase == .stalled { return Wording.brief(s.reason) }
        if case .stay(_, let reason, _)? = s.verdict { return Wording.brief(reason) }
        return "Етап \(s.stepNumber)/\(s.stepCount) · " + s.stepTitle
    }
    private var stageHelp: String {
        let s = status
        var lines = [s.stageLine]
        if let detail = s.detail { lines.append(detail) }
        if let reason = s.reason { lines.append(reason) }
        if let action = s.action { lines.append(action) }
        if let mac = Wording.macBusy(s.macBusy) { lines.append(mac) }
        lines += s.advisories.map { [$0.reason,$0.action].compactMap { $0 }.joined(separator:" ") }
        return lines.joined(separator:"\n")
    }

    /// Where FocusBar has its «Далі» button: can I leave?
    private var chip: (text: String, color: Color, help: String)? {
        let s = status
        let full = [s.reason,s.action].compactMap { $0 }.joined(separator:" ")
        switch s.phase {
        case .attention: return ("Не йди",.red,full)
        case .stalled: return ("Завис?",.orange,full)
        case .repairing: return ("Лагоджу",.orange,full)
        case .completed: return ("Готово",tint,"")
        case .cancelled: return ("Скасовано",.secondary,"")
        case .running, .waiting:
            switch s.verdict {
            case .go(_, let odds)?:
                return ("Можна йти",tint,Wording.go(finish:s.remainingSeconds.map { clockText(now.addingTimeInterval($0)) },odds:odds))
            case .stay(let action, let reason, _)?:
                return ("Не йди",.red,[reason,action].compactMap { $0 }.joined(separator:" "))
            case .pending(let seconds)?:
                return (seconds.map { "Вердикт " + clockText(now.addingTimeInterval($0)) } ?? "Вердикт згодом",.secondary,
                        "Після перевірки Windows скажу, чи можна лишити реліз без тебе.")
            case nil: return nil
            }
        }
    }
}

/// FocusBar's «Далі» button, as a label.
struct VerdictChip: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text).font(.system(size:11,weight:.semibold)).lineLimit(1).fixedSize()
            .foregroundStyle(color)
            .padding(.horizontal,9).frame(height:22)
            .background(color.opacity(0.15),in:RoundedRectangle(cornerRadius:9))
    }
}

/// FocusBar's timeline, drawn the same way, but only to look at.
struct ReleaseTrack: View {
    let progress: Double
    let color: Color
    var body: some View {
        GeometryReader { geo in
            let inset: CGFloat = 6, width = max(0,geo.size.width - 2*inset)
            let x = inset + width * min(1,max(0,progress))
            ZStack(alignment:.leading) {
                RoundedRectangle(cornerRadius:3).fill(Color(nsColor:.labelColor).opacity(0.13))
                    .frame(width:width,height:6).offset(x:inset)
                RoundedRectangle(cornerRadius:3)
                    .fill(LinearGradient(colors:[color,Color(nsColor:NSColor(color).blended(withFraction:0.30,of:.white) ?? NSColor(color))],startPoint:.leading,endPoint:.trailing))
                    .frame(width:x - inset,height:6).offset(x:inset)
                Circle().fill(color).overlay(Circle().strokeBorder(Color.white.opacity(0.82),lineWidth:1.3))
                    .frame(width:7,height:7).offset(x:x - 3.5)
            }.frame(height:geo.size.height)
        }
    }
}

/// `FocusBar --render-release OUT.png --run DIR [--at ISO] [--above PNG] [--width 370] [--light]`:
/// the card as a picture, optionally under a capture of the widget. Touches no FocusBar state.
enum ReleaseRender {
    @MainActor static func run(_ args: [String]) -> Int32 {
        func value(_ flag: String) -> String? { args.firstIndex(of:flag).flatMap { args.indices.contains($0+1) ? args[$0+1] : nil } }
        guard let out = value("--render-release"), let run = value("--run") else {
            FileHandle.standardError.write(Data("usage: FocusBar --render-release OUT.png --run DIR [--at ISO] [--above PNG] [--width 370] [--light]\n".utf8))
            return 2
        }
        let engine = MonitorEngine(locator:RunLocator(roots:RunLocator.configuredRoots()))
        let directory = URL(fileURLWithPath:run,isDirectory:true)
        let at = value("--at").flatMap { ISO8601DateFormatter().date(from:$0) }
        guard let reading = at.map({ engine.read(directory:directory,asOf:$0) }) ?? engine.read(directory:directory) else { return 1 }
        let dark = !args.contains("--light")
        let width = CGFloat(Double(value("--width") ?? "370") ?? 370)
        let card = ReleaseCard(status:reading.status,now:at ?? Date(),solid:true)
            .frame(width:width,height:ReleaseDock.height(reading.status))
            .environment(\.colorScheme,dark ? .dark : .light)
        let renderer = ImageRenderer(content:card)
        renderer.scale = 2
        guard let image = renderer.cgImage else { return 1 }
        let above = value("--above").flatMap { NSImage(contentsOfFile:$0)?.cgImage(forProposedRect:nil,context:nil,hints:nil) }
        let pad = 32, gap = Int(ReleaseDock.gap * 2)
        let w = max(image.width,above?.width ?? 0) + 2*pad
        let h = image.height + (above.map { $0.height + gap } ?? 0) + 2*pad
        guard let ctx = CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { return 1 }
        ctx.setFillColor(dark ? CGColor(gray:0.08,alpha:1) : CGColor(gray:0.85,alpha:1)); ctx.fill(CGRect(x:0,y:0,width:w,height:h))
        ctx.draw(image,in:CGRect(x:pad,y:pad,width:image.width,height:image.height))
        if let above { ctx.draw(above,in:CGRect(x:pad,y:pad+image.height+gap,width:above.width,height:above.height)) }
        guard let png = ctx.makeImage().flatMap({ NSBitmapImageRep(cgImage:$0).representation(using:.png,properties:[:]) }) else { return 1 }
        do { try png.write(to:URL(fileURLWithPath:out)); print(out); return 0 } catch { return 1 }
    }
}
