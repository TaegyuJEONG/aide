// First run, both switches: a guide that stays on screen until they are on. It only reads windows and draws; it clicks nothing.
//  - Second switch (Screen Recording): a label right beside Aide's own switch in System Settings.
//  - First switch (Accessibility): macOS lets no app look inside another app's window before that switch is on. Where the
//    window is, is known, and Aide is at the top of that list: the same ring goes where the first switch stands (measured).
//    With another window size, and when the second switch is not found, the label sits beside the list.
//  - The Mac's own question ("Open System Settings"): the label sits under it and names that button.
import AppKit
import ApplicationServices
import SwiftUI

/// One thing in another app's window, as the accessibility tree gives it. A test makes these by hand.
protocol UINode {
    var role: String { get }
    var subrole: String { get }
    var name: String { get }
    var on: Bool { get }
    var frame: CGRect { get }   // from the top left corner of the main screen
    var kids: [UINode] { get }
}

struct AXUINode: UINode {
    let el: AXUIElement
    private func read(_ a: String) -> AnyObject? { var v: AnyObject?; AXUIElementCopyAttributeValue(el, a as CFString, &v); return v }
    var role: String { read(kAXRoleAttribute) as? String ?? "" }
    var subrole: String { read(kAXSubroleAttribute) as? String ?? "" }
    /// a switch has no title of its own on some versions of macOS: then its description or the text it points to
    var name: String {
        for a in [kAXTitleAttribute, kAXDescriptionAttribute] { if let s = read(a) as? String, !s.isEmpty { return s } }
        guard let t = read(kAXTitleUIElementAttribute), CFGetTypeID(t) == AXUIElementGetTypeID() else { return "" }
        var v: AnyObject?; AXUIElementCopyAttributeValue(t as! AXUIElement, kAXValueAttribute as CFString, &v)
        return v as? String ?? ""
    }
    var on: Bool { (read(kAXValueAttribute) as? NSNumber)?.intValue == 1 }
    var frame: CGRect {
        guard let p = read(kAXPositionAttribute), let s = read(kAXSizeAttribute),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return .zero }
        var o = CGPoint.zero, z = CGSize.zero
        AXValueGetValue(p as! AXValue, .cgPoint, &o); AXValueGetValue(s as! AXValue, .cgSize, &z)
        return CGRect(origin: o, size: z)
    }
    var kids: [UINode] { (read(kAXChildrenAttribute) as? [AXUIElement] ?? []).map { AXUINode(el: $0) } }
}

enum SwitchFinder {
    struct Found: Equatable { var frame: CGRect; var on: Bool }

    /// Aide's switches in this window. Rows look like: AXRow > AXCell > [AXStaticText "Aide", AXCheckBox/AXSwitch]
    /// (read from System Settings on macOS 27.2). The text beside the switch is Aide's name when the switch has none.
    static func all(in window: UINode, app: String = "Aide") -> [Found] {
        var out: [Found] = [], seen = 0
        func walk(_ n: UINode, _ depth: Int) {
            seen += 1
            if depth > 16 || seen > 3000 { return }
            let kids = n.kids
            for k in kids where k.role == "AXCheckBox" && k.subrole == "AXSwitch" {
                if k.name == app || kids.contains(where: { $0.role == "AXStaticText" && text($0) == app }) { out.append(Found(frame: k.frame, on: k.on)) }
            }
            for k in kids where !["AXStaticText", "AXCheckBox", "AXButton", "AXToolbar", "AXScrollBar", "AXImage", "AXTextField"].contains(k.role) { walk(k, depth + 1) }
        }
        walk(window, 0)
        let w = window.frame
        return out.filter { w.contains($0.frame) } // a row scrolled away is outside the window
    }
    static func text(_ n: UINode) -> String {
        if let a = n as? AXUINode { var v: AnyObject?; AXUIElementCopyAttributeValue(a.el, kAXValueAttribute as CFString, &v); if let s = v as? String { return s } }
        return n.name
    }

    /// The one to point at. Two rows named Aide look the same from outside: point only when just one of them is off.
    static func pick(_ l: [Found]) -> Found? {
        if l.count == 1 { return l[0] }
        let off = l.filter { !$0.on }
        return off.count == 1 ? off[0] : nil
    }
}

/// The Mac's own box after the second switch: “Aide” may not be able to record the contents of your screen until it is quit.
/// [Later] [Quit & Reopen]. System Settings shows it as an alert sheet over the list. Found by its shape and Aide's name,
/// not by its words, which follow the Mac's language. Only while Aide's switch is on: other boxes there name Aide too.
enum ReopenBox {
    static func up(in windows: [UINode], app: String = "Aide") -> Bool { windows.contains { up($0, app, 0) } }
    private static func up(_ n: UINode, _ app: String, _ depth: Int) -> Bool {
        if n.role == "AXSheet" || ["AXDialog", "AXSystemDialog"].contains(n.subrole) { if asks(n, app) { return true } }
        // a sheet hangs on its window; the split view covers one that a pane shows
        return depth < 4 && n.kids.contains { ["AXSheet", "AXWindow", "AXGroup", "AXSplitGroup"].contains($0.role) && up($0, app, depth + 1) }
    }
    private static func asks(_ box: UINode, _ app: String) -> Bool {
        var buttons = 0, named = false, typed = false, seen = 0
        func walk(_ n: UINode, _ depth: Int) {
            seen += 1
            if depth > 8 || seen > 200 { return }
            for k in n.kids {
                switch k.role {
                case "AXButton": if !k.name.isEmpty { buttons += 1 }
                case "AXStaticText": if SwitchFinder.text(k).contains(app) { named = true }
                case "AXTextField": typed = true   // the Mac's password box
                default: walk(k, depth + 1)
                }
            }
        }
        walk(box, 0)
        return named && buttons >= 2 && !typed
    }
}

struct SwitchLabelView: View {
    let on: Bool
    var number = 2
    /// Aide's ring, the same one its row in the list shows
    private var logo: NSImage? { Bundle.main.url(forResource: "Aide", withExtension: "icns").flatMap { NSImage(contentsOf: $0) } }
    var body: some View {
        HStack(spacing: 0) {
            Capsule().strokeBorder(Color.black, lineWidth: 3).background(Capsule().inset(by: -2).strokeBorder(Color.white.opacity(0.8), lineWidth: 1.5))
                .frame(width: SwitchLabel.ring.width, height: SwitchLabel.ring.height)
            HStack(spacing: 9) {
                if let logo { Image(nsImage: logo).resizable().frame(width: 22, height: 22).padding(3).background(Circle().fill(Color.white)) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(on ? "✓ Aide is on" : "Turn on Aide").font(.system(size: 14, weight: .semibold))
                    if !on { Text("Switch \(number) of 2").font(.system(size: 11.5, weight: .medium)).opacity(0.7) }
                }
            }
            .foregroundColor(.white).fixedSize()
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(white: 0.09)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.22), lineWidth: 1))
            .padding(.leading, 12)
            .shadow(color: .black.opacity(0.32), radius: 13, y: 8)
        }
        .padding(SwitchLabel.margin)
    }
}

/// The same label with no switch to ring: under the window it speaks of
struct DockLabelView: View {
    let title: String, small: String
    var side = 0   // -1: it stands right of the list and points left, 1: left of it
    private var logo: NSImage? { Bundle.main.url(forResource: "Aide", withExtension: "icns").flatMap { NSImage(contentsOf: $0) } }
    var body: some View {
        HStack(spacing: 9) {
            if side < 0 { Image(systemName: "arrow.left").font(.system(size: 17, weight: .bold)) }
            if let logo { Image(nsImage: logo).resizable().frame(width: 22, height: 22).padding(3).background(Circle().fill(Color.white)) }
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 14, weight: .semibold))
                if !small.isEmpty { Text(small).font(.system(size: 11.5, weight: .medium)).opacity(0.7) }
            }
            if side > 0 { Image(systemName: "arrow.right").font(.system(size: 17, weight: .bold)) }
        }
        .foregroundColor(.white).fixedSize()
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(white: 0.09)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.22), lineWidth: 1))
    }
}

/// The switch is on: System Settings goes away, and this asks for "Quit & Reopen" in the middle of the screen
struct RestartBoxView: View {
    let press: () -> Void
    private var logo: NSImage? { Bundle.main.url(forResource: "Aide", withExtension: "icns").flatMap { NSImage(contentsOf: $0) } }
    var body: some View {
        VStack(spacing: 12) {
            if let logo { Image(nsImage: logo).resizable().frame(width: 54, height: 54) }
            Text("Aide is on").font(.system(size: 16, weight: .semibold))
            Text("Your Mac lets me see the screen after I start again.").font(.system(size: 13)).opacity(0.75)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            Button(action: press) {
                Text("Quit & Reopen").font(.system(size: 14, weight: .semibold)).foregroundColor(.black)
                    .frame(maxWidth: .infinity).padding(.vertical, 9)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white)).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }
        .foregroundColor(.white).padding(20).frame(width: 280)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color(white: 0.09)))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.white.opacity(0.22), lineWidth: 1))
    }
}
/// A click on it counts even though another app is in front
private final class FirstClickView<V: View>: NSHostingView<V> { override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true } }

final class SwitchLabel {
    enum Guide: Equatable { case beside(SwitchFinder.Found), under(CGRect, String, String), list(CGRect, String, String) }
    static let shared = SwitchLabel()
    static let ring = CGSize(width: 48, height: 28), margin: CGFloat = 28   // 6 pt around the switch (36 x 16)
    private var panel: NSPanel?
    private var timer: Timer?
    private var busy = false
    private var shown: Guide?
    private var which = 0                                // 1: Accessibility, 2: Screen Recording
    private var waitsSince: Date?, onSeen = false        // since when the switch is on for a new process; seen on in the list
    private var restartBox: NSPanel?
    private let q = DispatchQueue(label: "aide.switch-label")

    /// Called every second by Perms: the switch the first run waits for, 0 when none
    func follow(_ n: Int) {
        if n != which { which = n; waitsSince = nil; onSeen = false }
        if n > 0, timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.tick() }
        } else if n == 0, timer != nil {
            timer?.invalidate(); timer = nil; closeRestart(); Perms.box(false)
            // the switch was just turned on: leave "Aide is on" for a moment
            var on = false
            if case .beside(let f)? = shown { on = f.on }
            DispatchQueue.main.asyncAfter(deadline: .now() + (on ? 1.2 : 0)) { [weak self] in if self?.timer == nil { self?.show(nil) } }
        }
    }

    /// The front window of an app, from the top left of the main screen. The place of a window needs no permission.
    /// clear: nothing when another app's window lies over it
    private static func window(clear: Bool = false, where mine: ([String: Any]) -> Bool) -> CGRect? {
        var over: [CGRect] = []
        let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        for w in all {
            guard let b = w[kCGWindowBounds as String] as? NSDictionary, let f = CGRect(dictionaryRepresentation: b), f.width > 180, f.height > 90 else { continue }
            if mine(w) { return clear && over.contains { $0.intersects(f) } ? nil : f }
            if (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 { over.append(f) }
        }
        return nil
    }

    /// With no switch to point at: under the Mac's question, or beside System Settings while nothing covers it
    private func under(_ app: NSRunningApplication?) -> Guide? {
        let n = "Switch \(which) of 2"
        if let f = Self.window(where: { ["universalaccessauthwarn", "usernotificationcenter"].contains(($0[kCGWindowOwnerName as String] as? String ?? "").lowercased()) }) {
            return .under(f, "Click Open System Settings", n)
        }
        guard let app, let f = Self.window(clear: true, where: { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier }) else { return nil }
        return .list(f, "Turn on Aide", n + ". Find Aide in this list")
    }

    /// The first switch of the Accessibility list in a window at `f` (from the top left). Read on macOS 27.2: the window is
    /// 740 wide, the first row's switch has its middle 48.5 from the right edge and 155 from the top. The list goes by name,
    /// so "Aide" stands first. nil with another width: the window is then not laid out as measured.
    static func firstSwitch(in f: CGRect) -> CGRect? {
        abs(f.width - 740) <= 2 && f.height >= 200 ? CGRect(x: f.maxX - 48.5 - 18, y: f.minY + 155 - 8, width: 36, height: 16) : nil
    }

    private func first(_ app: NSRunningApplication) -> Guide? {
        // no need for it to be the app in front: nothing lies over its window, so the ring is on the switch
        guard let f = Self.window(clear: true, where: { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier }),
              let s = Self.firstSwitch(in: f) else { return nil }
        return .beside(.init(frame: s, on: false))
    }

    private func tick() {
        guard !busy else { return }
        let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first
        guard which == 2, let app else {
            // the Mac's question lies on top of System Settings: then `first` finds no clear window, and `under` names its button
            show((which == 1 ? app.flatMap(first) : nil) ?? under(app)); if which == 2 { restart(false) }; return
        }
        busy = true
        let front = app.isActive, waits = Perms.state.screenWaits
        let pid = app.processIdentifier
        q.async { [weak self] in
            let ax = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(ax, 1)
            var w: AnyObject?
            AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &w)
            var found: SwitchFinder.Found?
            if front, let w, CFGetTypeID(w) == AXUIElementGetTypeID() { found = SwitchFinder.pick(SwitchFinder.all(in: AXUINode(el: w as! AXUIElement))) }
            var l: AnyObject?
            AXUIElementCopyAttributeValue(ax, kAXWindowsAttribute as CFString, &l)
            let windows = (l as? [AXUIElement] ?? []).map { AXUINode(el: $0) }
            // the switch reads on in the list behind the box, a little before a new process says so
            // once Aide has to restart, a sheet there is that box, also if its words are not read
            let box = !app.isHidden && (waits ? ReopenBox.up(in: windows) || windows.contains { $0.kids.contains { $0.role == "AXSheet" } }
                : ReopenBox.up(in: windows) && windows.contains { SwitchFinder.pick(SwitchFinder.all(in: $0))?.on == true })
            DispatchQueue.main.async {
                guard let self else { return }
                self.busy = false
                guard self.timer != nil, self.which == 2 else { return }
                self.restart(box, on: found?.on == true)
                if self.restartBox != nil || box { self.show(nil) }
                else if let found { self.show(.beside(found)) }
                else { self.show(self.under(app)) }
            }
        }
    }

    /// One ask only. While the Mac's own box is up it is the ask: nothing is closed under it. Only when the Mac shows none
    /// (or after "Later") System Settings goes away and Aide's own box asks for the same button.
    static let ownBoxAfter = 3.0   // time for the Mac's box to come up
    static func needsOwnBox(waitsSince: Date?, now: Date = Date()) -> Bool {
        waitsSince.map { now.timeIntervalSince($0) >= ownBoxAfter } ?? false
    }
    private func restart(_ box: Bool, on: Bool = false) {
        if (box || on) && !onSeen { onSeen = true; Perms.lookSoon() }
        let waits = Perms.state.screenWaits
        waitsSince = waits && !box ? (waitsSince ?? Date()) : nil
        if !waits || box { closeRestart() }
        else if restartBox == nil, Self.needsOwnBox(waitsSince: waitsSince) { Perms.hideSettings(); openRestart() }
        Perms.box(restartBox != nil || box)
    }
    private func openRestart() {
        let host = FirstClickView(rootView: RestartBoxView { [weak self] in self?.closeRestart(); Perms.reopenNow() })
        let size = host.fittingSize
        let p = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = true
        p.level = .floating; p.hidesOnDeactivate = false; p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.contentView = host
        if let v = NSScreen.screens.first?.visibleFrame { p.setFrameOrigin(NSPoint(x: v.midX - size.width / 2, y: v.midY - size.height / 2)) }
        p.orderFrontRegardless()
        restartBox = p
    }
    private func closeRestart() { restartBox?.orderOut(nil); restartBox = nil }

    /// The place under a window (`f` from the top left): under it, over it when there is no room, else inside its lower edge
    static func dock(_ f: CGRect, _ size: NSSize, mainHeight h: CGFloat, screen: CGRect) -> NSPoint {
        let bottom = h - f.maxY, top = h - f.minY
        let y = bottom - 10 - size.height >= screen.minY ? bottom - 10 - size.height
            : top + 10 + size.height <= screen.maxY ? top + 10 : max(bottom, screen.minY) + 14
        return NSPoint(x: min(max(f.midX - size.width / 2, screen.minX + 8), screen.maxX - size.width - 8), y: y)
    }

    /// Where the label's window goes for a switch at `f` (from the top left) on a main screen `h` points high
    static func origin(_ f: CGRect, _ size: NSSize, mainHeight h: CGFloat) -> NSPoint {
        NSPoint(x: f.midX - margin - ring.width / 2, y: h - f.midY - size.height / 2)
    }

    /// Beside System Settings, at the height of its list: right of it, else left, else on the head of the pane. Never under the
    /// window: it is as high as a small screen. taken: what Aide's card covers at the right edge
    static func beside(_ f: CGRect, _ size: (Int) -> NSSize, mainHeight h: CGFloat, screen: CGRect, taken: CGFloat) -> (NSPoint, Int) {
        let r = size(-1), l = size(1), y = h - f.minY - 170
        if f.maxX + 12 + r.width <= screen.maxX - taken { return (NSPoint(x: f.maxX + 12, y: y - r.height / 2), -1) }
        if f.minX - 12 - l.width >= screen.minX { return (NSPoint(x: f.minX - 12 - l.width, y: y - l.height / 2), 1) }
        let c = size(0)
        return (NSPoint(x: min(f.maxX, screen.maxX - taken) - c.width - 20, y: h - f.minY - 12 - c.height), 0)
    }

    private func show(_ g: Guide?) {
        if g == shown { return }
        let was = shown
        shown = g
        guard let g else { panel?.orderOut(nil); return }
        // already on when first seen: nothing to point at
        if case .beside(let f) = g, f.on, was == nil { panel?.orderOut(nil); return }
        let p = panel ?? {
            let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
            p.level = .floating; p.ignoresMouseEvents = true; p.hidesOnDeactivate = false
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel = p
            return p
        }()
        let h = NSScreen.screens.first?.frame.height ?? 0
        let host: NSView, size: NSSize, at: NSPoint
        switch g {
        case .beside(let f):
            let v = NSHostingView(rootView: SwitchLabelView(on: f.on, number: which)); host = v; size = v.fittingSize
            at = SwitchLabel.origin(f.frame, size, mainHeight: h)
        case .under(let f, let title, let small):
            let v = NSHostingView(rootView: DockLabelView(title: title, small: small)); host = v; size = v.fittingSize
            let mid = NSPoint(x: f.midX, y: h - f.midY)
            let s = NSScreen.screens.first { $0.frame.contains(mid) } ?? NSScreen.screens.first
            at = SwitchLabel.dock(f, size, mainHeight: h, screen: s?.visibleFrame ?? .zero)
        case .list(let f, let title, let small):
            let mid = NSPoint(x: f.midX, y: h - f.midY)
            let s = NSScreen.screens.first { $0.frame.contains(mid) } ?? NSScreen.screens.first
            let v = { (side: Int) in NSHostingView(rootView: DockLabelView(title: title, small: small, side: side)) }
            let (p, side) = SwitchLabel.beside(f, { v($0).fittingSize }, mainHeight: h, screen: s?.visibleFrame ?? .zero, taken: s == NSScreen.screens.first ? 430 : 0)
            at = p; host = v(side); size = host.fittingSize
        }
        p.contentView = host
        p.setFrame(NSRect(origin: at, size: size), display: true)
        p.orderFrontRegardless()
    }
}
