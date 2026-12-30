// First run, "Let Aide see what you see" (first-version spec 8.5; Command Center cc/firstrun.py and cc/welcome.html).
// Only this app can tell what macOS allowed it, and only this app can ask: the permissions belong to Aide.app, not to
// Command Center. So every second it writes what it has to <Aide home>/me/permissions.json (only when it changed),
// how it finds that out is in PermCheck.swift,
// and when the welcome page writes me/permissions-ask.json, it asks macOS once, which puts Aide
// in that System Settings list (Accessibility or Screen Recording) with its switch.
import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation
import Speech

enum Perms {
    static let me: URL = {
        let env = ProcessInfo.processInfo.environment["AIDE_HOME"].flatMap { $0.isEmpty ? nil : $0 }
        let home = env.map { URL(fileURLWithPath: ($0 as NSString).expandingTildeInPath) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aide")
        return home.appendingPathComponent("me")
    }()
    static var lastWritten = ""
    static var lastAsk = ""
    static let iso = ISO8601DateFormatter()

    static func mic() -> String {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .restricted: return "restricted"
        default: return "notDetermined"
        }
    }

    static func speech() -> String {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .restricted: return "restricted"
        default: return "notDetermined"
        }
    }

    private static func firstRun() -> [String: Any]? {
        guard let d = try? Data(contentsOf: me.appendingPathComponent("first-run.json")) else { return nil }
        return try? JSONSerialization.jsonObject(with: d) as? [String: Any]
    }

    /// The welcome page's first step says why before the Mac asks (cc/welcome.html asks through permissions-ask.json). While
    /// that step is on, a press on the talk key does not bring up the Mac's questions by itself. Only if the page never
    /// opened (nothing after a minute) the key asks after all, so nobody is stuck.
    static let launched = Date()
    static func welcomeAsks(now: Date = Date()) -> Bool {
        guard let o = firstRun(), o["step"] as? String == "voice" else { return false }
        return o["started_at"] != nil || now.timeIntervalSince(launched) < 60
    }

    /// The first step's screen opens on the talk key, but this app holds that key, so the page may never see it: note the
    /// press and the release in me/first-run-key.json, which the page reads. Only a press on the voice step is noted.
    static var keyNoted = false
    static func talkKey(held: Bool) {
        if held {
            guard firstRun()?["step"] as? String == "voice" else { return }
        } else if !keyNoted { return }
        keyNoted = held
        if let data = try? JSONSerialization.data(withJSONObject: ["held": held, "at": iso.string(from: Date())]) {
            try? data.write(to: me.appendingPathComponent("first-run-key.json"), options: .atomic)
        }
    }

    // What macOS allows, read on `work` (PermCheck: a new process and the log take up to a second)
    static let work = DispatchQueue(label: "aide.perms")
    static var state = PermCheck.State()
    private static var looking = false, lookedAt = Date.distantPast, watchUntil = Date.distantPast
    private static var clean = 0            // looks in a row without the refusal, after one with it

    /// Full look: at the start, after an ask, and while the first run waits at the switches. Otherwise only the cheap answer.
    private static func watching() -> Bool { Date() < watchUntil || firstRun()?["step"] as? String == "see" }

    static func tick() {
        let own = PermCheck.own()
        let had = state.accessibility
        if own.accessibility { state.accessibility = true; state.accessibilityRefused = false } else if !watching() { state.accessibility = false }
        if own.screen { state.screen = true; state.screenRefused = false; state.screenWaits = false }
        write()
        ask()
        let open = firstRun()
        switched(on: seen && !had && own.accessibility, screen: own.screen, open: open)
        closeAsked()
        SwitchLabel.shared.follow(guide(open))
        guard !looking, !(own.accessibility && own.screen), lookedAt == .distantPast || (watching() && Date().timeIntervalSince(lookedAt) >= 1.5) else { return }
        looking = true
        work.async {
            let s = PermCheck.look()
            DispatchQueue.main.async { looking = false; lookedAt = Date(); took(s) }
        }
    }

    /// The switch the guide on screen is for: 1 Accessibility, 2 Screen Recording, 0 none
    static func guide(_ open: [String: Any]?) -> Int {
        guard open?["step"] as? String == "see" else { return 0 }
        switch open?["view"] as? String ?? "" {
        case "ax": return state.accessibility ? 0 : 1
        case "scr", "reopen": return state.screen ? 0 : 2
        default: return 0
        }
    }

    /// Also: the user removed Aide's old entry from a list. Ask once more, so that Aide comes back in it with a switch that
    /// works. Two looks without the refusal in a row, because one look can miss the line in the log.
    static func took(_ new: PermCheck.State) {
        var s = new
        // the switch is on (a new process says so) but this one cannot use it yet: not "on", and the page asks for Quit & Reopen
        if s.screen && !PermCheck.own().screen && !lateScreen() { s.screen = false; s.screenWaits = true }
        let gone = (screen: state.screenRefused && !s.screenRefused && !s.screen,
                    accessibility: state.accessibilityRefused && !s.accessibilityRefused && !s.accessibility)
        if let old = firstOld(s) { return renew(old, s) }
        if misplaced == .screen, !s.screen { s.screenRefused = true }
        if misplaced == .accessibility, !s.accessibility { s.accessibilityRefused = true }
        clean = gone.screen || gone.accessibility ? clean + 1 : 0
        if clean == 1 { s.screenRefused = s.screenRefused || gone.screen; s.accessibilityRefused = s.accessibilityRefused || gone.accessibility }
        state = s
        write()
        guard clean == 2 else { return }
        clean = 0
        if gone.accessibility { request("accessibility") } else if gone.screen { request("screen") }
    }

    // Leftovers of an earlier Aide are cleared here, once per list, so the user meets a fresh row with a switch that works.
    // If that does not help, the page says what to do by hand, as before ("..._refused").
    private static var renewed = Set<PermCheck.Service>(), askedNow = Set<PermCheck.Service>()
    private static var misplaced: PermCheck.Service?     // still saved under another app's id after a second try
    static var savedAfter = 3.0                          // the entry is in the log at once; the log itself comes a little late
    private static func firstOld(_ s: PermCheck.State) -> PermCheck.Service? {
        guard watching() else { return nil }
        if s.accessibilityRefused && !renewed.contains(.accessibility) { return .accessibility }
        return s.screenRefused && !renewed.contains(.screen) ? .screen : nil
    }
    /// This app's own entry was made for an earlier build: take it out, and ask again if the user is already at that switch
    private static func renew(_ old: PermCheck.Service, _ s: PermCheck.State) {
        renewed.insert(old)
        looking = true
        work.async {
            let done = PermCheck.dropOwn(old)
            DispatchQueue.main.async {
                looking = false; lookedAt = Date()
                guard done else { return took(s) }
                PermCheck.cleanSince = Date()
                let view = firstRun()?["view"] as? String ?? ""
                if askedNow.contains(old) || (reopened && view == (old == .screen ? "scr" : "ax")) { askList(old, again: true) }
            }
        }
    }
    /// Ask macOS for one of the two lists, then look under whose id it saved the entry. The pop-up helper is ended before the
    /// first ask, unless one of its boxes is up, and once more if the entry still went to another app.
    private static var forgot = false
    private static func askList(_ list: PermCheck.Service, again: Bool = false, lastTry: Bool = false) {
        let what = list == .screen ? "screen" : "accessibility"
        if !forgot && !promptUp() { forgot = true; PermCheck.forgetPlaces() }
        askedNow.insert(list)
        misplaced = nil
        let at = Date()
        request(what)
        if again { showList(what, pressed: false) }
        DispatchQueue.main.asyncAfter(deadline: .now() + savedAfter) {
            work.async {
                let text = PermCheck.log(Int(Date().timeIntervalSince(at)) + 1) ?? ""
                guard PermCheck.savedElsewhere(list, in: text) else { return }
                DispatchQueue.main.async {
                    guard !(list == .screen ? state.screen || state.screenWaits : state.accessibility) else { return }
                    if lastTry { misplaced = list; return }
                    PermCheck.forgetPlaces()
                    askList(list, again: true, lastTry: true)
                }
            }
        }
    }

    /// Screen Recording is on, but this process still says no: macOS wants the app restarted, and its own box offers "Quit &
    /// Reopen". Whoever clicks "Later" there gets the restart from here: the app ends, and Aide starts the installed app again
    /// (coworker.ts launchHelper). Once: if the new process says no too, the new answer is simply used. True = use it now.
    static var lateSince: Date?
    static var reopened = false
    static var restartedAt = Date.distantPast
    static var quit: () -> Void = { exit(0) }
    static let lateAfter = 25.0   // long enough to read the Mac's own "Quit & Reopen" box
    static let afterBox = 5.0
    /// A "Quit & Reopen" box is on screen, the Mac's or Aide's own (SwitchLabel): only then Aide asks for that button, as a step of its own
    static var reopenBox = false
    static func box(_ up: Bool) { if up != reopenBox { reopenBox = up; write() } }
    private static func lateScreen() -> Bool {
        if Date().timeIntervalSince(restartedAt) < 600 { return true }
        // the box is still up, and Aide is asking for its button: never go away under it. Closed with "Later": soon after
        if reopenBox { lateSince = Date().addingTimeInterval(afterBox - lateAfter); return false }
        let since = lateSince ?? Date()
        lateSince = since
        guard Date().timeIntervalSince(since) >= lateAfter, !fnDown else { return false }
        restartedAt = Date()
        write()
        quit()
        return false
    }

    /// "Quit & Reopen" pressed in Aide's own box or on the page: only when the switch really is on. The engine starts Aide again
    static func reopenNow() { if state.screenWaits { restartedAt = Date(); write(); quit() } }

    /// "at" is when an answer last changed, or when this app started: the welcome page tells from it that Aide came back
    private static var answers = "", answersAt = ""
    static func write() {
        var now: [String: Any] = ["accessibility": state.accessibility, "screen": state.screen,
                                  "accessibility_refused": state.accessibilityRefused, "screen_refused": state.screenRefused,
                                  "screen_waits": state.screenWaits, "reopen_box": reopenBox,
                                  "microphone": mic(), "speech": speech()]
        let a = (try? JSONSerialization.data(withJSONObject: now, options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        if a != answers { answers = a; answersAt = iso.string(from: Date()) }
        now["asked"] = lastAsk
        now["reopened"] = reopened
        now["restarted"] = restartedAt == .distantPast ? "" : iso.string(from: restartedAt)
        if let d = try? JSONSerialization.data(withJSONObject: now, options: [.sortedKeys]),
           let key = String(data: d, encoding: .utf8), key != lastWritten || !FileManager.default.fileExists(atPath: me.appendingPathComponent("permissions.json").path) {
            var out = now
            out["at"] = answersAt
            if let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .prettyPrinted]) {
                try? FileManager.default.createDirectory(at: me, withIntermediateDirectories: true)
                if (try? data.write(to: me.appendingPathComponent("permissions.json"), options: .atomic)) != nil { lastWritten = key }
            }
        }
    }

    /// An ask from the welcome page: once per ask, and only a fresh one. The last one answered is kept in permissions.json, so
    /// a restart in the middle ("Quit & Reopen") does not bring the same box up again.
    static func ask() {
        guard let d = try? Data(contentsOf: me.appendingPathComponent("permissions-ask.json")),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let what = o["ask"] as? String, let at = o["at"] as? String, at != lastAsk else { return }
        lastAsk = at
        write()
        guard let when = iso.date(from: at), Date().timeIntervalSince(when) < 60 else { return }
        // "Quit and reopen Aide" on the welcome page: only when the switch really is on
        if what == "reopen" { reopenNow(); return }
        let list = what == "accessibility" || what == "screen"
        if list { watchUntil = Date().addingTimeInterval(600); lookedAt = .distantPast }
        if list { askList(what == "screen" ? .screen : .accessibility); showList(what, pressed: o["open"] as? Bool ?? false) } else { request(what) }
    }

    /// The list in System Settings. After a press on the page's button it opens at once. When Aide asks on its own, the Mac's
    /// box comes first and its "Open System Settings" opens the list: only if no box came (macOS shows it once) do we open it.
    static var promptUp: () -> Bool = {
        let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        return all.contains { ["universalaccessauthwarn", "usernotificationcenter"].contains(($0[kCGWindowOwnerName as String] as? String ?? "").lowercased()) }
    }
    static var openList: (String) -> Void = { what in
        let anchor = what == "accessibility" ? "Privacy_Accessibility" : "Privacy_ScreenCapture"
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") { NSWorkspace.shared.open(url) }
    }
    static func showList(_ what: String, pressed: Bool) {
        // the short wait lets the request put Aide into the list before the list is shown
        DispatchQueue.main.asyncAfter(deadline: .now() + (pressed ? 0.4 : 1.5)) { if pressed || !promptUp() { openList(what) } }
    }

    /// System Settings out of the way, politely: hidden, never quit, and only when it is in front
    static var tidy: () -> Void = {
        if let a = NSWorkspace.shared.frontmostApplication, a.bundleIdentifier == "com.apple.systempreferences" { a.hide() }
    }
    /// Out of the way for Aide's own "Quit & Reopen" box, also when another window is in front. The Mac's box hangs on it and goes too
    static var hideSettings: () -> Void = { NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.hide() }
    /// The switch was just seen on: ask a new process now, not at the next turn
    static func lookSoon() { lookedAt = .distantPast }
    private static var seen = false, tidiedBack = false, escFor = "", escAsked = ""
    /// What follows a switch turning on, and the step that closes Aide
    static func switched(on accessibility: Bool, screen: Bool, open: [String: Any]?) {
        let step = open?["step"] as? String ?? "", view = open?["view"] as? String ?? ""
        if accessibility {
            Overlay.shared.watchEsc()   // a key monitor made before the switch was on hears nothing
            if step == "see" { tidy() }
        }
        // back after "Quit & Reopen": the list it was pressed in may still be in front
        if !seen && screen && step == "see" && ["scr", "reopen", "fish"].contains(view) && !tidiedBack { tidiedBack = true; tidy() }
        seen = true
        // the step "press Escape": the card is open and waits for the click. The keyboard stays with the app the user is in
        let at = "\(step)/\(view)"
        Overlay.shared.escStep(at == "see/esc")
        if at != escFor { escFor = at; if at == "see/esc" { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { Overlay.shared.standReady() } } }
    }
    /// Escape pressed in the welcome page (cc/firstrun.py): the card is closed from here
    static func closeAsked() {
        guard let d = try? Data(contentsOf: me.appendingPathComponent("first-run-esc.json")),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let at = o["at"] as? String, at != escAsked else { return }
        escAsked = at
        if let when = iso.date(from: at), Date().timeIntervalSince(when) < 10 { Overlay.shared.closeChat() }
    }

    // Test: what would have been asked, instead of asking macOS
    static var onRequest: ((String) -> Void)?
    static func request(_ what: String) {
        if let t = onRequest { t(what); return }
        if what == "accessibility" {
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        } else if what == "screen" {
            _ = CGRequestScreenCaptureAccess()
        } else if what == "microphone" {
            // the voice step: the microphone first. The page says its next line and then asks for "speech". A page that does
            // not is covered here a little later (a "no" to speech does not stop talking, see main.swift talkAllowed)
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                if ok { DispatchQueue.main.asyncAfter(deadline: .now() + 8) { request("speech") } }
            }
        } else if what == "speech" {
            if SFSpeechRecognizer.authorizationStatus() == .notDetermined && !askedSpeech { askedSpeech = true; SFSpeechRecognizer.requestAuthorization { _ in } }
        }
    }
    private static var askedSpeech = false

    static func start() {
        _ = launched
        if let d = try? Data(contentsOf: me.appendingPathComponent("permissions.json")),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let a = o["asked"] as? String {
            lastAsk = a
            restartedAt = iso.date(from: o["restarted"] as? String ?? "") ?? .distantPast
            reopened = o["screen_waits"] as? Bool ?? false   // this run is the one after "Quit & Reopen"
        }
        tick()
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in tick() }
    }
}
