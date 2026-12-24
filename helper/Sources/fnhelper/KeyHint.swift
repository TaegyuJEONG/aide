// The picture of the talk key for the first run: a see-through keyboard with right Command lit (the first time Aide asks the
// user to talk), or that one key alone (every later ask). Aide sends "keyhint": "big" | "small" | "" in ui.json, and the
// picture goes away on the first press. It never takes the mouse or the keyboard.
import AppKit
import SwiftUI

struct KeyHintView: View {
    let big: Bool
    @State private var beat = false
    @Environment(\.accessibilityReduceMotion) private var still

    private func key(_ label: String = "", _ w: CGFloat = 40, dim: Bool = false) -> some View {
        Text(label).font(.system(size: label == "⌘" ? 12 : 11)).foregroundColor(.white.opacity(0.4)).fixedSize()
            .padding(.bottom, 5)
            .frame(width: w, height: 40, alignment: .bottom)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.white.opacity(0.06)))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(.white.opacity(0.2), lineWidth: 1))
            .opacity(dim ? 0.55 : 1)
    }
    private var lit: some View {
        Text("⌘").font(.system(size: 12, weight: .semibold)).foregroundColor(.black)
            .padding(.bottom, 5)
            .frame(width: 56, height: 40, alignment: .bottom)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.white))
            .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(.white.opacity(beat ? 0.08 : 0.16)).padding(beat ? -11 : -8))
            .animation(still ? nil : .easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: beat)
            .onAppear { beat = !still }
    }
    private func blanks(_ n: Int) -> some View { ForEach(0..<n, id: \.self) { _ in key(dim: true) } }
    private func plate<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        c().padding(10)
            // dark glass: the design draws it over a dark desktop, and white keys must also show over a white page
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(white: 0.1).opacity(0.62)))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.white.opacity(0.22), lineWidth: 1))
    }
    private var name: some View {
        Text("right Command").font(.system(size: 14, weight: .semibold)).foregroundColor(.white).fixedSize()
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(Color(white: 0.1).opacity(0.62)))
    }

    var body: some View {
        Group {
            if big {
                plate {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) { blanks(13); key("delete", 64, dim: true) }
                        HStack(spacing: 6) { key("tab", 58, dim: true); blanks(12); key("", 46, dim: true) }
                        HStack(spacing: 6) { key("caps", 70, dim: true); blanks(11); key("return", 80, dim: true) }
                        HStack(spacing: 6) { key("shift", 92, dim: true); blanks(10); key("shift", 104, dim: true) }
                        HStack(spacing: 6) {
                            key("fn"); key("control"); key("option"); key("⌘", 56); key("", 232)
                            lit.overlay(alignment: .bottom) { name.offset(y: 40) }.zIndex(1)
                            key("option"); key("", 134)
                        }
                    }
                }
            } else {
                VStack(spacing: 9) { plate { lit.padding(8) }; name }
            }
        }
        .padding(.top, 14).padding(.horizontal, 14).padding(.bottom, big ? 40 : 14)
        .environment(\.colorScheme, .dark)
    }
}

final class KeyHint {
    static let shared = KeyHint()
    private(set) var showing = ""     // "big", "small" or "" (nothing on screen)
    private var last = ""             // what Aide last asked for: the same ask does not come back after a press
    private var panel: NSPanel?
    /// Test: where to put it instead of the screen
    var place: ((NSSize) -> NSPoint)?

    /// `v`: ui.json's "keyhint", a word ("big"), or {"show": "small", "at": 123} to show the same picture again after a press
    static func parse(_ v: Any?) -> (show: String, token: String) {
        let d = v as? [String: Any]
        let raw = (v as? String) ?? (d?["show"] as? String) ?? ""
        let show = ["big", "small"].contains(raw) ? raw : ""
        return (show, show.isEmpty ? "" : show + ((d?["at"] as? NSNumber).map { "@\($0)" } ?? ""))
    }

    func want(_ v: Any?) {
        let (show, token) = KeyHint.parse(v)
        if token == last { return }
        last = token
        if show.isEmpty { hide() } else { draw(show) }
    }
    /// The talk key went down
    func pressed() { hide() }

    private func hide() {
        guard !showing.isEmpty, let p = panel else { return }
        showing = ""
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.25; p.animator().alphaValue = 0 }, completionHandler: { [weak self] in
            if self?.showing.isEmpty == true { p.orderOut(nil); p.contentView = nil }
        })
    }

    private func draw(_ show: String) {
        let p = panel ?? {
            let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
            p.level = .statusBar; p.ignoresMouseEvents = true
            p.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
            panel = p
            return p
        }()
        let host = NSHostingView(rootView: KeyHintView(big: show == "big"))
        let size = host.fittingSize
        p.contentView = host
        let at: NSPoint
        if let place { at = place(size) } else {
            // as in the design: near the bottom, a little left of the middle, so it stays clear of Aide's card on the right
            let v = (stageScreen() ?? NSScreen.main)?.visibleFrame ?? .zero
            at = NSPoint(x: max(v.minX + 8, v.midX - 190 - size.width / 2), y: v.minY + 70)
        }
        p.setFrame(NSRect(origin: at, size: size), display: true)
        if !p.isVisible || showing.isEmpty { p.alphaValue = 0 }
        showing = show
        p.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { $0.duration = 0.5; p.animator().alphaValue = 1 }
    }
}
