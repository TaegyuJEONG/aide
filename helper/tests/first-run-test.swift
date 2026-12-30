import SwiftUI

// Compiled by helper/tests/run.sh together with Sources/fnhelper (all but main.swift). Nothing here asks macOS for anything:
// every permission answer is a stand-in, and the windows are drawn far outside every screen.
//   SHOTS=<folder> keeps pictures of the card, the key pictures and the switch label.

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

struct Fake: UINode {
    var role: String; var subrole = ""; var name = ""; var on = false; var frame = CGRect.zero; var kids: [UINode] = []
}

@main struct FirstRunTest {
    static var failed = 0
    static func ok(_ what: String, _ good: Bool) { if !good { failed += 1 }; print("\(good ? "ok  " : "FAIL") \(what)") }
    static func spin(_ sec: Double) { RunLoop.main.run(until: Date().addingTimeInterval(sec)) }
    static let me = Perms.me
    static func read(_ f: String) -> [String: Any] {
        (try? Data(contentsOf: me.appendingPathComponent(f))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    }
    static func write(_ f: String, _ o: [String: Any]) { try! JSONSerialization.data(withJSONObject: o).write(to: me.appendingPathComponent(f), options: .atomic) }

    // tccd's real lines from the failed test of 2026-12-24
    static func line(_ service: String, app: String = PermCheck.me) -> String {
        """
        2026-12-24 10:28:16.465 Df tccd[174:9bea7c] [com.apple.TCC:access] Failed to match existing code requirement for subject \(app) and service \(service)
        \tcdhash H"73b0b7e1ae1df808fec04f885d87c4ea74c6121c"
        \tidentifier "tech.talktoaide.aide" and certificate leaf = H"f9dfe2a3e2da3e309c5899eed738954b3e739e8d"
        """
    }

    // tccd's real line from the mix-up of 2026-12-29
    static func saved(_ service: String, _ app: String = PermCheck.me, _ type: String = "Modify") -> String {
        "2026-12-29 10:17:15.648 Df tccd[175:7ea290] [com.apple.TCC:events] Publishing <TCCDEvent: type=\(type), service=\(service), identifier_type=Bundle ID, identifier=\(app)> to 0 subscribers: {\n}\n"
    }

    static func permissions() {
        typealias A = PermCheck.Answer
        let no = A(accessibility: false, screen: false)
        func look(own: A, fresh: A?, log: String?) -> PermCheck.State {
            PermCheck.own = { own }; PermCheck.fresh = { fresh }; PermCheck.log = { _ in log }
            return PermCheck.look()
        }
        ok("off: both read off, and nothing is called refused", look(own: no, fresh: no, log: "") == .init())
        ok("on: both read on", look(own: A(accessibility: true, screen: true), fresh: nil, log: nil) == .init(accessibility: true, screen: true))
        ok("on in Settings but refused for this app: off and refused", look(own: no, fresh: no, log: line("kTCCServiceScreenCapture") + "\n" + line("kTCCServiceAccessibility"))
            == .init(accessibilityRefused: true, screenRefused: true))
        ok("only the refused one is marked", look(own: A(accessibility: true, screen: false), fresh: no, log: line("kTCCServiceScreenCapture")) == .init(accessibility: true, screenRefused: true))
        ok("another app's refusal is not ours", look(own: no, fresh: no, log: line("kTCCServiceScreenCapture", app: "dev.other.app")) == .init())
        ok("a switch that works is never called refused", look(own: no, fresh: A(accessibility: true, screen: true), log: line("kTCCServiceScreenCapture")) == .init(accessibility: true, screen: true))
        ok("log not readable: off, nothing claimed", look(own: no, fresh: nil, log: nil) == .init())
        let daily = "dev.other.aide.helper", sc = "kTCCServiceScreenCapture"
        ok("2026-12-29: my entry saved under another Aide's id is seen", PermCheck.savedElsewhere(.screen, in: saved(sc, daily)))
        ok("saved under my own id: fine, also next to another app's", !PermCheck.savedElsewhere(.screen, in: saved(sc, daily) + saved(sc)))
        ok("the other list, a removed entry or silence say nothing", !PermCheck.savedElsewhere(.screen, in: saved("kTCCServiceAccessibility", daily) + saved(sc, daily, "Delete")) && !PermCheck.savedElsewhere(.screen, in: ""))

        // the long-running app: what it writes for the welcome page
        var asked: [String] = [], quits = 0
        Perms.onRequest = { asked.append($0) }
        var opened: [String] = [], promptShown = false
        Perms.openList = { opened.append($0) }          // never System Settings itself
        Perms.promptUp = { promptShown }
        Perms.tidy = {}
        Perms.quit = { quits += 1 }
        var forgets = 0, dropped: [PermCheck.Service] = [], canDrop = true
        PermCheck.forgetPlaces = { forgets += 1 }        // never the Mac's own helper, never a real entry
        PermCheck.dropOwn = { dropped.append($0); return canDrop }
        Perms.savedAfter = 0.3
        PermCheck.own = { no }; PermCheck.fresh = { no }; PermCheck.log = { _ in "" }
        write("first-run.json", ["step": "see", "view": "scr", "started_at": "x"])
        Perms.start(); spin(0.5)
        ok("off is written", read("permissions.json")["screen"] as? Bool == false && read("permissions.json")["screen_refused"] as? Bool == false)
        let at = read("permissions.json")["at"] as? String
        spin(1.1)
        write("permissions-ask.json", ["ask": "screen", "at": Perms.iso.string(from: Date())])
        Perms.tick(); spin(0.3)
        ok("the page's ask goes to macOS once", asked == ["screen"])
        ok("and the Mac's pop-up helper starts fresh before it", forgets == 1)
        ok("and does not look like a restart to the page", read("permissions.json")["at"] as? String == at)
        spin(1.6)
        ok("no box from the Mac: Aide opens the list itself", opened == ["screen"])
        promptShown = true; Perms.showList("screen", pressed: false); spin(1.8)
        ok("the Mac's box is up: its own button opens the list, not Aide", opened == ["screen"])
        Perms.showList("accessibility", pressed: true); spin(0.7)
        ok("the page's button opens the list at once", opened == ["screen", "accessibility"])
        write("permissions-ask.json", ["ask": "reopen", "at": Perms.iso.string(from: Date().addingTimeInterval(1))])
        Perms.tick(); spin(0.2)
        ok("reopen is refused while the switch is off", quits == 0)
        Perms.lastAsk = ""; write("permissions-ask.json", ["ask": "screen", "at": Perms.iso.string(from: Date())]); Perms.tick(); spin(0.2); asked = ["screen"]
        ok("the answered ask is remembered over a restart", read("permissions.json")["asked"] as? String == Perms.lastAsk && !Perms.lastAsk.isEmpty)
        Perms.lastAsk = ""; Perms.start(); spin(0.3)
        ok("so \"Quit & Reopen\" does not bring the same box again", asked == ["screen"])

        spin(1.6)                                        // the earlier ask has had its turn at the list
        promptShown = false; opened = []
        PermCheck.log = { _ in saved("kTCCServiceScreenCapture") }
        Perms.took(.init(accessibility: true, screenRefused: true)); spin(0.3)
        ok("old entry of my own: Aide removes it and asks again, and the page never says refused", dropped == [.screen] && asked == ["screen", "screen"] && read("permissions.json")["screen_refused"] as? Bool == false)
        spin(1.6)
        ok("and the list is shown again", opened == ["screen"] && forgets == 1)

        PermCheck.log = { _ in saved("kTCCServiceScreenCapture", "dev.other.aide.helper") }
        asked = []
        write("permissions-ask.json", ["ask": "screen", "at": Perms.iso.string(from: Date().addingTimeInterval(2))])
        Perms.tick(); spin(2.0)
        ok("saved under another app's id: a fresh helper and one more ask, no more", asked == ["screen", "screen"] && forgets == 2)
        Perms.took(.init(accessibility: true));
        ok("still under another id: the page is told, so nobody is stuck", read("permissions.json")["screen_refused"] as? Bool == true)
        PermCheck.log = { _ in "" }
        write("permissions-ask.json", ["ask": "screen", "at": Perms.iso.string(from: Date().addingTimeInterval(3))])
        Perms.tick(); spin(0.5); Perms.took(.init(accessibility: true)); Perms.took(.init(accessibility: true))
        ok("Ask again clears that", read("permissions.json")["screen_refused"] as? Bool == false)
        asked = ["screen"]

        canDrop = false
        Perms.took(.init(accessibility: true, screenRefused: true))
        ok("each list is cleared once only: after that the user is told", dropped == [.screen])
        ok("refused is written", read("permissions.json")["screen_refused"] as? Bool == true)
        Perms.took(.init(accessibility: true))
        ok("one clean look is not trusted", read("permissions.json")["screen_refused"] as? Bool == true && asked.count == 1)
        Perms.took(.init(accessibility: true))
        ok("old entry removed: Aide asks again by itself, so it is back in the list", asked == ["screen", "screen"] && read("permissions.json")["screen_refused"] as? Bool == false)

        Perms.took(.init(accessibility: true, screen: true))
        ok("switched on, Mac's restart box still open: not on yet, and the page asks for Quit & Reopen", read("permissions.json")["screen"] as? Bool == false && read("permissions.json")["screen_waits"] as? Bool == true && quits == 0)
        ok("no box of the Mac seen yet: the page is not told of one", read("permissions.json")["reopen_box"] as? Bool == false)
        Perms.box(true)
        ok("the Mac's box is up: the page is told, so Aide asks for its button now", read("permissions.json")["reopen_box"] as? Bool == true)
        Perms.lateSince = Date().addingTimeInterval(-Perms.lateAfter - 1)
        Perms.took(.init(accessibility: true, screen: true))
        ok("Aide never restarts itself under the open box", quits == 0)
        Perms.box(false); Perms.took(.init(accessibility: true, screen: true))
        ok("closed: the Mac gets a moment to do it", quits == 0 && read("permissions.json")["reopen_box"] as? Bool == false)
        Perms.lateSince = Date().addingTimeInterval(-Perms.lateAfter - 1)
        fnDown = true; Perms.took(.init(accessibility: true, screen: true)); fnDown = false
        ok("never while the user is talking", quits == 0)
        Perms.took(.init(accessibility: true, screen: true))
        ok("\"Later\": the app restarts itself", quits == 1)
        Perms.took(.init(accessibility: true, screen: true))
        ok("once only, then the new answer is used", quits == 1 && read("permissions.json")["screen"] as? Bool == true)

        write("first-run.json", ["step": "voice"])
        ok("voice step: the key does not bring up the Mac's questions, also before the page is shown", Perms.welcomeAsks())
        ok("a page that never opens leaves nobody stuck", !Perms.welcomeAsks(now: Date().addingTimeInterval(120)))
        write("first-run.json", ["step": "voice", "started_at": "x"])
        ok("with the page shown only the page asks", Perms.welcomeAsks(now: Date().addingTimeInterval(120)))
        write("first-run.json", ["step": "name"])
        ok("after the voice step the key may ask again", !Perms.welcomeAsks())
    }

    static func switches() {
        // the shape and the numbers System Settings gave on macOS 27.2
        func row(_ name: String, _ on: Bool, _ y: CGFloat, named: Bool = true) -> UINode {
            Fake(role: "AXRow", subrole: "AXOutlineRow", kids: [Fake(role: "AXCell", kids: [
                Fake(role: "AXStaticText", name: name, frame: CGRect(x: 1544, y: y, width: 61, height: 24)),
                Fake(role: "AXCheckBox", subrole: "AXSwitch", name: named ? name : "", on: on, frame: CGRect(x: 1957, y: y + 5, width: 36, height: 16))])])
        }
        func window(_ rows: [UINode]) -> UINode {
            Fake(role: "AXWindow", frame: CGRect(x: 1283, y: 438, width: 740, height: 923), kids: [Fake(role: "AXGroup", kids: [Fake(role: "AXSplitGroup", kids: [
                Fake(role: "AXGroup", kids: [Fake(role: "AXScrollArea", kids: [Fake(role: "AXOutline", kids: [Fake(role: "AXRow", kids: [Fake(role: "AXStaticText", name: "Aide")])])])]),
                Fake(role: "AXGroup", kids: [Fake(role: "AXScrollArea", kids: [Fake(role: "AXGroup", kids: [Fake(role: "AXScrollArea", kids: [Fake(role: "AXOutline", kids: rows)])])])])])])])
        }
        let aide = CGRect(x: 1957, y: 577, width: 36, height: 16)
        ok("Aide's own switch is found", SwitchFinder.all(in: window([row("Aide", false, 572), row("Zoom", true, 614)])) == [.init(frame: aide, on: false)])
        ok("also when the switch has no name of its own", SwitchFinder.all(in: window([row("Zoom", true, 530), row("Aide", true, 572, named: false)])) == [.init(frame: aide, on: true)])
        ok("no Aide in the list: nothing", SwitchFinder.all(in: window([row("Zoom", true, 572)])).isEmpty)
        ok("a row scrolled out of the window: nothing", SwitchFinder.all(in: window([row("Aide", false, 1500)])).isEmpty)
        ok("two rows named Aide: the one that is off", SwitchFinder.pick(SwitchFinder.all(in: window([row("Aide", true, 530), row("Aide", false, 572)])))?.frame == aide)
        ok("two that look the same: no guess", SwitchFinder.pick(SwitchFinder.all(in: window([row("Aide", false, 530), row("Aide", false, 572)]))) == nil)
        // the Mac's box after the second switch, an alert sheet over the list
        func sheet(_ title: String, _ buttons: [String], field: Bool = false) -> UINode {
            Fake(role: "AXSheet", kids: [Fake(role: "AXImage"), Fake(role: "AXStaticText", name: title)] + buttons.map { Fake(role: "AXButton", name: $0) } + (field ? [Fake(role: "AXTextField")] : []))
        }
        func over(_ s: UINode) -> [UINode] { let w = window([row("Aide", true, 572)]) as! Fake; return [Fake(role: w.role, frame: w.frame, kids: w.kids + [s])] }
        ok("the Quit & Reopen box is seen", ReopenBox.up(in: over(sheet("“Aide” may not be able to record the contents of your screen until it is quit.", ["Later", "Quit & Reopen"]))))
        ok("in the Mac's own language too", ReopenBox.up(in: over(sheet("‘Aide’을(를) 종료할 때까지 화면 콘텐츠를 기록하지 못할 수 있습니다.", ["나중에", "종료 및 다시 열기"]))))
        ok("no box: only the list, with Aide in it", !ReopenBox.up(in: [window([row("Aide", true, 572)])]))
        ok("another app's box is not ours", !ReopenBox.up(in: over(sheet("“Zoom” may not be able to record the contents of your screen until it is quit.", ["Later", "Quit & Reopen"]))))
        ok("the Mac's password box is not it", !ReopenBox.up(in: over(sheet("Privacy & Security wants to turn on Aide. Enter your password.", ["Cancel", "Modify Settings"], field: true))))
        let o = SwitchLabel.origin(aide, NSSize(width: 200, height: 100), mainHeight: 1440)
        let scr = CGRect(x: 0, y: 0, width: 2560, height: 1400), pill = NSSize(width: 200, height: 40)
        ok("no switch to ring: the guide sits under the window", SwitchLabel.dock(CGRect(x: 800, y: 200, width: 700, height: 600), pill, mainHeight: 1440, screen: scr) == NSPoint(x: 1050, y: 590))
        ok("a window as high as the screen: inside its lower edge", scr.contains(CGRect(origin: SwitchLabel.dock(CGRect(x: 800, y: 40, width: 700, height: 1390), pill, mainHeight: 1440, screen: scr), size: pill)))
        let t = Date()
        ok("Aide's own Quit & Reopen box: only once the switch is on", !SwitchLabel.needsOwnBox(waitsSince: nil) && !SwitchLabel.needsOwnBox(waitsSince: t, now: t) && SwitchLabel.needsOwnBox(waitsSince: t, now: t.addingTimeInterval(SwitchLabel.ownBoxAfter)))
        let (b, side) = SwitchLabel.beside(CGRect(x: 53, y: 85, width: 740, height: 923), { _ in pill }, mainHeight: 1080, screen: CGRect(x: 0, y: 0, width: 1855, height: 1050), taken: 430)
        ok("the user's own screen, 2026-12-29: the guide stands right of the list", b == NSPoint(x: 805, y: 805) && side == -1)
        ok("Settings at the right edge, by Aide's card: left of the list", SwitchLabel.beside(CGRect(x: 900, y: 85, width: 740, height: 923), { _ in pill }, mainHeight: 1080, screen: CGRect(x: 0, y: 0, width: 1855, height: 1050), taken: 430).1 == 1)
        let mine = SwitchLabel.firstSwitch(in: CGRect(x: 53, y: 445, width: 740, height: 923))
        ok("first switch, not readable yet: the ring goes on the list's first row", mine.map { $0.midX == 744.5 && $0.midY == 600 } == true)
        ok("a window of another width: no ring", SwitchLabel.firstSwitch(in: CGRect(x: 0, y: 0, width: 900, height: 700)) == nil)
        ok("the ring sits around the switch", o.x + SwitchLabel.margin + SwitchLabel.ring.width / 2 == aide.midX && 1440 - (o.y + 50) == aide.midY)
    }

    static func keys() {
        let k = KeyHint.shared
        k.place = { _ in NSPoint(x: -30000, y: -30000) }
        k.want("big"); ok("big: the keyboard shows", k.showing == "big")
        k.pressed(); ok("a press hides it", k.showing == "")
        k.want("big"); ok("the same ask does not bring it back", k.showing == "")
        k.want(""); k.want("small"); ok("a later ask shows the one key", k.showing == "small")
        k.want("small"); ok("it stays", k.showing == "small")
        k.want(nil); ok("no word for it: hidden", k.showing == "")
        k.want(["show": "small", "at": 5]); k.pressed(); k.want(["show": "small", "at": 6]); ok("the same picture again with a new time", k.showing == "small")
        k.want("nonsense"); ok("an unknown word hides it", k.showing == "")
    }

    static func picture(_ w: NSWindow) -> CGImage? {
        typealias F = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        guard let f = dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage") else { return nil }
        return unsafeBitCast(f, to: F.self)(.null, 8, UInt32(w.windowNumber), 1 | 8)?.takeRetainedValue()
    }
    static func offscreen<V: View>(_ v: V, _ size: NSSize) -> NSWindow {
        let w = NSWindow(contentRect: NSRect(x: -30000, y: -30000, width: size.width, height: size.height), styleMask: .borderless, backing: .buffered, defer: false)
        let host = NSHostingView(rootView: v); host.sizingOptions = []
        w.isOpaque = false; w.backgroundColor = .clear; w.contentView = host; w.orderFrontRegardless()
        return w
    }

    static func card() {
        let dir = ProcessInfo.processInfo.environment["SHOTS"]
        func save(_ w: NSWindow, _ name: String) {
            guard let dir, let i = picture(w) else { return }
            try? NSBitmapImageRep(cgImage: i).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
        }
        let s = Overlay.shared.state
        s.room = 1300
        let w = offscreen(OverlayView(s: s, pinned: true).padding(.top, 26), NSSize(width: 466, height: 760))
        let sizer = NSHostingView(rootView: OverlayView(s: s))
        func height() -> CGFloat { sizer.layoutSubtreeIfNeeded(); return sizer.fittingSize.height }
        func now(_ icon: String, _ title: String) -> [[String: Any]] { [["id": "now", "kind": "tool", "icon": "sf:\(icon)", "title": title, "state": "run"]] }
        func ui(_ o: [String: Any]) { Overlay.shared.apply(["engine": ["model": "Sonnet"], "speed": 1].merging(o) { _, b in b }); spin(0.9) }
        let ask = "What should I call you? Hold the Command key, just right of the space bar, and tell me your name."
        ui(["mode": "idle", "reply": ask])
        let plain = height()
        ui(["mode": "idle", "reply": ask, "activity": now("person.fill", "Asking your name"), "why": "to check that I hear you, and to remember you"])
        save(w, "card-name")
        let both = height()
        ok("the Now line and the Why line show while Aide waits", s.why == "to check that I hear you, and to remember you" && both > plain + 45)
        ui(["mode": "idle", "reply": ask, "activity": now("person.fill", "Asking your name"), "why": ""])
        ok("an empty Why hides them again, as in everyday use", s.why.isEmpty && height() < both - 45)
        ui(["mode": "speaking", "reply": "Turn on the switch next to Aide. Your Mac may ask for Touch ID.", "activity": now("accessibility", "Waiting for the Accessibility switch"), "why": "so I can read the words and click"])
        save(w, "card-ax")
        ui(["mode": "idle", "reply": "The Designer is asking: how should I mark an AI signal in your answer? Color the words, or underline them?", "heard": "Add a feature to remove the AI signals.", "pack": "Aide",
            "activity": now("questionmark.bubble.fill", "Asking you the Designer's question"), "why": "it is your product, so you decide",
            "roles": [["id": "example-designer", "pack": "Aide", "role": "Designer", "title": "Design how they are marked", "state": "ask", "model": "Example", "asks": true, "context": "I can color the words, or put a line under them.", "reply": "How should I mark an AI signal in your answer?"],
                      ["id": "example-coder", "pack": "Aide", "role": "Coder", "title": "Find the AI signals", "state": "run", "model": "Example", "steps": [["id": "now", "kind": "tool", "icon": "sf:chevron.left.forwardslash.chevron.right", "title": "Looking for long dashes and filler words", "state": "run"]]]]])
        save(w, "card-ask")
        for (name, dark) in [("dark", true), ("light", false)] {
            let k = offscreen(ZStack { (dark ? Color(red: 0.17, green: 0.18, blue: 0.25) : Color.white); KeyHintView(big: true) }, NSSize(width: 800, height: 340))
            let one = offscreen(ZStack { (dark ? Color(red: 0.17, green: 0.18, blue: 0.25) : Color.white); KeyHintView(big: false) }, NSSize(width: 240, height: 160))
            spin(0.6); save(k, "keys-big-\(name)"); save(one, "keys-small-\(name)")
        }
        let l = offscreen(ZStack { Color(white: 0.93); VStack { SwitchLabelView(on: false); SwitchLabelView(on: true); DockLabelView(title: "Turn on Aide", small: "Switch 1 of 2. Find Aide in this list", side: -1); RestartBoxView {} } }, NSSize(width: 340, height: 600))
        spin(0.4); save(l, "switch-label")
    }

    static func main() {
        let domain = ProcessInfo.processInfo.processName
        guard domain.hasPrefix("first-run-test"), ProcessInfo.processInfo.environment["AIDE_HOME"]?.contains("aide-helper-test") == true else { print("FAIL run this through helper/tests/run.sh"); exit(1) }
        UserDefaults.standard.removePersistentDomain(forName: domain)
        NSApplication.shared.setActivationPolicy(.prohibited)
        try! FileManager.default.createDirectory(at: me, withIntermediateDirectories: true)
        permissions(); switches(); keys(); card()
        UserDefaults.standard.removePersistentDomain(forName: domain)
        print(failed == 0 ? "all pass" : "\(failed) fail")
        exit(failed == 0 ? 0 : 1)
    }
}
