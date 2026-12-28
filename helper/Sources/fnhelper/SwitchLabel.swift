// First run, the second switch (Screen Recording): a label right beside Aide's own switch in System Settings. Only then:
// finding the switch needs Accessibility, which is the first switch. It only reads the window and draws; it clicks nothing.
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
    private static func text(_ n: UINode) -> String {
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

struct SwitchLabelView: View {
    let on: Bool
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
                    if !on { Text("Switch 2 of 2").font(.system(size: 11.5, weight: .medium)).opacity(0.7) }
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

final class SwitchLabel {
    static let shared = SwitchLabel()
    static let ring = CGSize(width: 48, height: 28), margin: CGFloat = 28   // 6 pt around the switch (36 x 16)
    private var panel: NSPanel?
    private var timer: Timer?
    private var busy = false
    private var shown: SwitchFinder.Found?
    private let q = DispatchQueue(label: "aide.switch-label")

    /// Called every 2 seconds by Perms: `on` while the first run waits for the second switch
    func follow(_ on: Bool) {
        if on, timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.tick() }
        } else if !on, timer != nil {
            timer?.invalidate(); timer = nil
            // the switch was just turned on: leave "Aide is on" for a moment
            DispatchQueue.main.asyncAfter(deadline: .now() + (shown?.on == true ? 1.2 : 0)) { [weak self] in if self?.timer == nil { self?.show(nil) } }
        }
    }

    private func tick() {
        guard !busy else { return }
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == "com.apple.systempreferences" else { show(nil); return }
        busy = true
        let pid = app.processIdentifier
        q.async { [weak self] in
            let ax = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(ax, 1)
            var w: AnyObject?
            AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &w)
            var found: SwitchFinder.Found?
            if let w, CFGetTypeID(w) == AXUIElementGetTypeID() { found = SwitchFinder.pick(SwitchFinder.all(in: AXUINode(el: w as! AXUIElement))) }
            DispatchQueue.main.async {
                guard let self else { return }
                self.busy = false
                if self.timer != nil { self.show(found) }
            }
        }
    }

    /// Where the label's window goes for a switch at `f` (from the top left) on a main screen `h` points high
    static func origin(_ f: CGRect, _ size: NSSize, mainHeight h: CGFloat) -> NSPoint {
        NSPoint(x: f.midX - margin - ring.width / 2, y: h - f.midY - size.height / 2)
    }

    private func show(_ f: SwitchFinder.Found?) {
        if f == shown { return }
        let was = shown
        shown = f
        guard let f else { panel?.orderOut(nil); return }
        // already on when first seen: nothing to point at
        if f.on && (was == nil || was?.on == true) && panel?.isVisible != true { return }
        let p = panel ?? {
            let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
            p.level = .floating; p.ignoresMouseEvents = true
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel = p
            return p
        }()
        let host = NSHostingView(rootView: SwitchLabelView(on: f.on))
        let size = host.fittingSize
        p.contentView = host
        p.setFrame(NSRect(origin: SwitchLabel.origin(f.frame, size, mainHeight: NSScreen.screens.first?.frame.height ?? 0), size: size), display: true)
        p.orderFrontRegardless()
    }
}
