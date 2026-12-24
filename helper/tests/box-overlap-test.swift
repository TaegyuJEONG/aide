import SwiftUI

// Compiled by helper/tests/run.sh together with Sources/fnhelper (all but main.swift).
// Feeds states through Overlay.apply (the same path as ui.json), draws the box in a window far outside every screen,
// and reads where each card is drawn in EVERY frame of the animations (CardProbe). No card may draw over another,
// and an open role card keeps room for the tabs on its top edge.

// Stand-ins for what main.swift gives the box code
func emit(_ obj: [String: Any]) {}
func took(_ what: String, since t0: Date, over ms: Double = 15) {}
let projectDir = NSTemporaryDirectory()
var fnDown = false
var talkByClick = false
func pressed(byClick: Bool = false) {}
func released() {}
func cancelled() {}
func talkOffForTyping() {}
func discardRecording() {}

final class Probe: NSView {
    static var all: [() -> Probe?] = []
    var name = ""
    override var isFlipped: Bool { true }
    static func make(_ name: String) -> NSView {
        let p = Probe(); p.name = name
        all.append { [weak p] in p }
        return p
    }
}

struct Card { let name: String; var rect: CGRect; let alpha: CGFloat; var cut = false } // cut: the top is scrolled under the edge

@main struct BoxOverlapTest {
    static var window: NSWindow!
    static var failed = 0
    static let shots = ProcessInfo.processInfo.environment["SHOTS"]  // a folder: keep a picture of the worst frame of each case

    static func cards() -> [Card] {
        var out: [Card] = []
        var viewport: CGRect?
        for get in Probe.all {
            guard let p = get(), p.window === window, let content = window.contentView else { continue }
            var alpha: CGFloat = 1, hidden = false
            var v: NSView? = p
            while let x = v {
                alpha *= x.alphaValue * CGFloat(x.layer?.opacity ?? 1)
                hidden = hidden || x.isHidden
                v = x.superview
            }
            var r = p.convert(p.bounds, to: content)
            if !content.isFlipped { r.origin.y = content.bounds.height - r.maxY }
            if hidden || r.height < 1 { continue }
            if p.name == "viewport" { viewport = r; continue }
            out.append(Card(name: p.name, rect: r, alpha: alpha))
        }
        // Cards in the scrolling part are cut to it: what is scrolled out is not drawn
        if let vp = viewport {
            out = out.compactMap { c in
                guard !["mine", "aide", "restart"].contains(c.name) else { return c }
                let r = c.rect.intersection(vp)
                return r.isNull || r.height < 0.5 ? nil : Card(name: c.name, rect: r, alpha: c.alpha, cut: r.minY > c.rect.minY + 0.5)
            }
        }
        return out.sorted { $0.rect.minY < $1.rect.minY }
    }

    /// Worst pair in this frame: how many points too close (above 0 = touching what it must not touch)
    static func worst(_ list: [Card]) -> (CGFloat, String) {
        var best: (CGFloat, String) = (-.infinity, "")
        for (i, a) in list.enumerated() where a.alpha > 0.05 && !a.name.hasPrefix("edge:") {
            for b in list.dropFirst(i + 1) where b.alpha > 0.05 && b.name != a.name && !b.name.hasPrefix("edge:") {
                // Unfolded role cards carry tabs 12pt above their top edge
                let need: CGFloat = b.name.hasPrefix("role:") && b.rect.height > 50 && !b.cut ? 12 : 0
                let gap = b.rect.minY - a.rect.maxY
                let bad = need - gap
                if bad > best.0 { best = (bad, "\(a.name) over \(b.name), gap \(String(format: "%.1f", gap))pt") }
            }
        }
        return best
    }

    /// A role card's outline has its own probe ("edge:"). It must sit exactly on the card in every frame: an outline that
    /// is swapped instead of resized is drawn at its final size at once, a second edge beside the growing background
    static func strayEdge(_ list: [Card]) -> CGFloat {
        list.filter { $0.name.hasPrefix("edge:") && $0.alpha > 0.05 }.map { e in
            list.filter { $0.name == "role:" + e.name.dropFirst(5) }.map { max(abs($0.rect.minY - e.rect.minY), abs($0.rect.maxY - e.rect.maxY)) }.min() ?? 0
        }.max() ?? 0
    }

    static func picture() -> CGImage? {
        typealias F = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        guard let f = dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage") else { return nil }
        return unsafeBitCast(f, to: F.self)(.null, 8, UInt32(window.windowNumber), 1 | 16)?.takeRetainedValue()
    }

    static func spin(_ sec: Double) { RunLoop.main.run(until: Date().addingTimeInterval(sec)) }

    /// Runs `act` and watches every frame for `seconds`
    static func watch(_ what: String, seconds: Double = 0.7, _ act: () -> Void) {
        let before = cards()
        act()
        var frames = 0, bad = 0, max: (CGFloat, String) = (-.infinity, ""), image: CGImage?
        var trace: [String] = []
        var edgeFrames = 0, edgeMax: CGFloat = 0
        let t0 = Date()
        while Date().timeIntervalSince(t0) < seconds {
            spin(0.008)
            let list = cards(), w = worst(list)
            frames += 1
            let off = strayEdge(list)
            if off > 1 { edgeFrames += 1; edgeMax = Swift.max(edgeMax, off) }
            if w.0 > 0.6 { bad += 1 }
            if w.0 > max.0 { max = w; if w.0 > 0.6, shots != nil { image = picture() } }
            trace.append(list.map { "\($0.name) \(Int($0.rect.minY))-\(Int($0.rect.maxY))" + ($0.alpha < 0.99 ? String(format: " a%.2f", $0.alpha) : "") }.joined(separator: " | "))
        }
        // The case must really have moved something, or it proves nothing
        let after = cards()
        let moved = after.map { "\($0.name)\($0.rect)" } != before.map { "\($0.name)\($0.rect)" }
        let ok = bad == 0 && edgeFrames == 0 && moved && !after.isEmpty
        if !ok { failed += 1 }
        print("\(ok ? "ok  " : "FAIL") \(what): \(bad)/\(frames) frames too close, worst \(max.0 > 0.6 ? String(format: "%.1fpt (", max.0) + max.1 + ")" : "none")\(edgeFrames > 0 ? ", outline off its card in \(edgeFrames) frames (up to \(Int(edgeMax))pt)" : "")\(moved ? "" : " (NOTHING MOVED)")")
        if ProcessInfo.processInfo.environment["TRACE"].map({ what.contains($0) }) ?? false { trace.forEach { print("      " + $0) } }
        if let dir = shots, let image {
            let name = what.replacingOccurrences(of: " ", with: "-")
            try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
        }
    }

    static func main() {
        let domain = ProcessInfo.processInfo.processName // this test's own settings, not the app's
        guard domain.hasPrefix("box-overlap-test") else { print("FAIL run this through helper/tests/run.sh"); exit(1) }
        UserDefaults.standard.removePersistentDomain(forName: domain)
        UserDefaults.standard.set([String](), forKey: "aide.box.seen")

        NSApplication.shared.setActivationPolicy(.prohibited)
        CardProbe.maker = Probe.make
        let s = Overlay.shared.state
        s.room = 1300
        let host = NSHostingView(rootView: OverlayView(s: s, pinned: true))
        host.sizingOptions = []
        host.frame = NSRect(x: 0, y: 0, width: 440, height: 1400)
        window = NSWindow(contentRect: NSRect(x: -30000, y: -30000, width: 440, height: 1400), styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.contentView = host
        window.orderFrontRegardless()

        // The folded row is only the inside of a card. If it painted its own background or outline, the card would be drawn twice
        let row = NSHostingView(rootView: FoldedRoleRow(r: RoleItem(id: "x", pack: "acme", role: "PM", title: "T", state: "run", steps: [], reply: "", gather: false,
                                                                     open: nil, model: "", asks: false), open: {}))
        row.frame = NSRect(x: 0, y: 0, width: 386, height: 30)
        window.contentView = row
        spin(0.3)
        let painted = picture().flatMap { NSBitmapImageRep(cgImage: $0) }
        // Spots on the row's own edges and padding, clear of its icon, text and buttons
        let spots = [(3, 3), (5, 15), (200, 0), (200, 29), (383, 3)]
        let dirty = painted.map { img in spots.filter { (img.colorAt(x: $0.0, y: $0.1)?.alphaComponent ?? 1) > 0.02 }.count } ?? spots.count
        if dirty > 0 { failed += 1 }
        print("\(dirty == 0 ? "ok  " : "FAIL") the folded row paints no card of its own: \(dirty)/\(spots.count) spots painted")
        window.contentView = host

        let short = "Done."
        let long = "The arrow change passed QA but didn't go in, because it clashes with main in the decision notes file, which the PM joining the four changes is already set to sort out. You lose nothing, since the old button only showed this request's tools and steps. Role cards keep their own small History button."
        let huge = Array(repeating: long, count: 3).joined(separator: " ")
        func role(_ id: String, _ state: String = "run") -> [String: Any] {
            var r: [String: Any] = ["id": id, "role": "PM", "pack": "acme", "title": "Design first task on the user's own project", "state": state,
                                    "steps": [["id": "1", "title": "Test in a throwaway folder", "state": "run"]], "model": "Opus"]
            if state == "ask" { r["reply"] = "Should I go ahead?"; r["context"] = "The work is ready."; r["yes"] = "Go"; r["no"] = "No" }
            return r
        }
        var now: [String: Any] = [:]
        func ui(_ change: [String: Any]) {
            now.merge(change) { _, b in b }
            Overlay.shared.apply(now)
        }
        func start(_ reply: String, _ roles: [[String: Any]], mode: String = "idle", more: [String: Any] = [:]) {
            now = [:]
            UserDefaults.standard.set([String](), forKey: "aide.box.seen") // every case starts with its cards open, as new cards do
            s.userOpen = []; s.minimized = [:]; s.replyOpen = false; s.spot.y = 0; s.room = 1300
            ui(["mode": "idle", "reply": "", "roles": [[String: Any]](), "pack": "Aide"]); spin(0.3)
            ui(more.merging(["mode": mode, "reply": reply, "roles": roles]) { _, b in b })
            spin(1.0)
        }
        /// The same moves as the box's own buttons
        func press(_ animation: Animation, _ change: () -> Void) { withAnimation(animation) { change() }; Overlay.shared.relayout() }
        let two = [role("a"), role("b")]

        start(long, two)
        press(.easeInOut(duration: 0.3)) { s.userOpen = []; s.minimized = ["a": "run", "b": "run"] }; spin(1.0)
        watch("folded rows, reply shrinks") { ui(["reply": short]) }
        watch("folded rows, reply grows") { ui(["reply": long]) }
        start(short, two)
        watch("reply grows from short to long") { ui(["reply": long]) }
        watch("reply shrinks from long to short") { ui(["reply": short]) }
        start(long, two)
        watch("More opens the reply") { press(smooth) { s.replyOpen = true } }
        start(huge, two)
        press(smooth) { s.replyOpen = true }; spin(1.0)
        watch("Less folds the reply") { press(smooth) { s.replyOpen = false } }
        start(long, two)
        watch("waiting row appears") { ui(["roles": [role("a"), role("b", "ask")]]) }
        watch("waiting row disappears") { ui(["roles": two]) }
        start("", two, mode: "thinking")
        watch("thinking turns into a reply") { ui(["mode": "idle", "reply": long]) }
        watch("reply turns into thinking") { ui(["mode": "thinking", "reply": ""]) }
        start("", two)
        watch("slim card turns full") { ui(["reply": long]) }
        watch("full card turns slim") { ui(["reply": ""]) }
        start(long, two)
        watch("speaking starts on a long reply") { ui(["mode": "speaking"]) }
        watch("speaking ends") { ui(["mode": "idle"]) }
        start(long, two, more: ["history": 1])
        watch("tool steps appear in Aide's card") { ui(["steps": [["text": "Reading the file", "state": "run"], ["text": "Checking", "state": "run"]]]) }
        watch("tool steps disappear") { ui(["steps": [[String: Any]]()]) }
        start(long, two)
        watch("finished reports row appears") { ui(["inbox": ["count": 2, "asked": true, "items": [["id": "x", "who": "PM", "title": "One"], ["id": "y", "who": "QA", "title": "Two"]]]]) }
        watch("finished reports row disappears") { ui(["inbox": NSNull()]) }
        start(long, two)
        watch("role card added") { ui(["roles": [role("a"), role("b"), role("c")]]) }
        watch("role card removed") { ui(["roles": [role("a"), role("c")]]) }
        watch("role card folded") { press(.easeInOut(duration: 0.3)) { s.userOpen.remove("c"); s.minimized["c"] = "run" } }
        watch("role card unfolded") { press(.easeInOut(duration: 0.3)) { s.userOpen.insert("c"); s.minimized["c"] = nil } }
        watch("role card turns into a question") { ui(["roles": [role("a", "ask"), role("c")]]) }

        start(long, two)
        watch("memory card appears") { ui(["activity": [["id": "m", "kind": "memory", "title": "Used a note", "state": "done"]]]) }
        watch("choice list appears above nothing") { ui(["list": ["title": "Pick one", "items": ["One", "Two", "Three"]]]) }
        watch("role card added above memory and list") { ui(["roles": [role("a"), role("b"), role("c")]]) }
        watch("choice list disappears") { ui(["list": NSNull()]) }
        watch("memory card disappears") { ui(["activity": [[String: Any]]()]) }
        watch("set aside row appears") { ui(["parked": 2]) }
        watch("set aside row disappears") { ui(["parked": 0]) }
        start(long, two)
        watch("restart box appears") { ui(["restart": ["steps": [["key": "save", "text": "Saving", "state": "run"]]]]) }
        watch("restart box disappears") { ui(["restart": NSNull()]) }

        // Things the user opens and closes inside a card
        let tools: [[String: Any]] = (1...6).map { ["id": "t\($0)", "kind": "tool", "title": "Reading file number \($0)", "state": "done"] }
        var busyRole = role("b"); busyRole["steps"] = tools
        start(long, [role("a"), busyRole], more: ["activity": tools])
        watch("Aide's history opens") { press(smooth) { s.expanded.insert("__all_actions") } }
        watch("Aide's history closes") { press(smooth) { s.expanded.remove("__all_actions") } }
        watch("role history opens") { press(smooth) { s.historyOpen.insert("b"); s.expanded.insert("role-steps-b") } }
        watch("role history closes") { press(smooth) { s.historyOpen.remove("b"); s.expanded.remove("role-steps-b") } }
        watch("usage panel opens") { press(smooth) { s.usage = nil; s.usageOpen = true } }
        watch("usage panel closes") { press(smooth) { s.usageOpen = false } }
        watch("quick answers appear") { ui(["reply": long + " Shall I go on?", "asks": true, "picks": ["Yes", "No"]]) }
        var asking = role("b", "ask"); asking["context"] = huge; asking["body"] = huge
        start(long, [role("a"), asking])
        watch("More opens on a question card") { press(smooth) { s.textOpen.insert("b") } }
        watch("More closes on a question card") { press(smooth) { s.textOpen.remove("b") } }
        watch("answer given on a question card") { var r = asking; r["answer"] = "Go"; ui(["roles": [role("a"), r]]) }
        watch("question card ends as done") { var r = role("b", "done"); r["answer"] = "Go"; ui(["roles": [role("a"), r]]) }
        start(long, two, more: ["activity": [["id": "m", "kind": "memory", "title": "Used a note", "state": "done", "notes": [["pack": "acme", "index": 1, "text": long]]]]])
        watch("memory note folds") { press(smooth) { s.expanded.insert("m") } }

        start(long, two)
        watch("my words appear above") { ui(["heard": huge]) }
        watch("my words are cleared") { ui(["heard": ""]) }

        let many = (1...7).map { role("r\($0)") }
        for (place, y) in [("part-way", CGFloat(180)), ("to the end", CGFloat(100_000))] {
            start(short, many)
            s.room = 700; spin(0.6); s.spot.set(y); spin(0.6)
            if !s.spot.over { print("FAIL the column should be too tall (scrolled \(place))"); failed += 1 }
            watch("scrolled \(place), reply grows") { ui(["reply": long]) }
            s.spot.set(y); spin(0.6)
            watch("scrolled \(place), reply shrinks") { ui(["reply": short]) }
            s.spot.set(y); spin(0.6)
            watch("scrolled \(place), card turns slim") { ui(["reply": ""]) }
        }

        UserDefaults.standard.removePersistentDomain(forName: domain)
        print(failed == 0 ? "all cases pass" : "\(failed) case(s) fail")
        exit(failed == 0 ? 0 : 1)
    }
}
