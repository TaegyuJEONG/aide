// First run, "Let Aide see what you see" (first-version spec 8.5; Command Center cc/firstrun.py and cc/welcome.html).
// Only this app can tell what macOS allowed it, and only this app can ask: the permissions belong to Aide.app, not to
// Command Center. So every 2 seconds it writes what it has to <Aide home>/me/permissions.json (only when it changed),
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
        if own.accessibility { state.accessibility = true; state.accessibilityRefused = false } else if !watching() { state.accessibility = false }
        if own.screen { state.screen = true; state.screenRefused = false }
        write()
        ask()
        let open = firstRun()
        SwitchLabel.shared.follow(own.accessibility && !state.screen && open?["step"] as? String == "see" && open?["view"] as? String == "scr")
        guard !looking, !(own.accessibility && own.screen), lookedAt == .distantPast || (watching() && Date().timeIntervalSince(lookedAt) >= 4) else { return }
        looking = true
        work.async {
            let s = PermCheck.look()
            DispatchQueue.main.async { looking = false; lookedAt = Date(); took(s) }
        }
    }

    /// Also: the user removed Aide's old entry from a list. Ask once more, so that Aide comes back in it with a switch that
    /// works. Two looks without the refusal in a row, because one look can miss the line in the log.
    static func took(_ new: PermCheck.State) {
        var s = new
        if s.screen && !PermCheck.own().screen && !lateScreen() { s.screen = false }
        let gone = (screen: state.screenRefused && !s.screenRefused && !s.screen,
                    accessibility: state.accessibilityRefused && !s.accessibilityRefused && !s.accessibility)
        clean = gone.screen || gone.accessibility ? clean + 1 : 0
        if clean == 1 { s.screenRefused = s.screenRefused || gone.screen; s.accessibilityRefused = s.accessibilityRefused || gone.accessibility }
        state = s
        write()
        guard clean == 2 else { return }
        clean = 0
        if gone.accessibility { request("accessibility") } else if gone.screen { request("screen") }
    }

    /// Screen Recording is on, but this process still says no: macOS wants the app restarted, and its own box offers "Quit &
    /// Reopen". Whoever clicks "Later" there gets the restart from here: the app ends, and Aide starts the installed app again
    /// (coworker.ts launchHelper). Once: if the new process says no too, the new answer is simply used. True = use it now.
    static var lateSince: Date?
    static var restartedAt = Date.distantPast
    static var quit: () -> Void = { exit(0) }
    static let lateAfter = 15.0
    private static func lateScreen() -> Bool {
        if Date().timeIntervalSince(restartedAt) < 600 { return true }
        let since = lateSince ?? Date()
        lateSince = since
        guard Date().timeIntervalSince(since) >= lateAfter, !fnDown else { return false }
        restartedAt = Date()
        write()
        quit()
        return false
    }

    /// "at" is when an answer last changed, or when this app started: the welcome page tells from it that Aide came back
    private static var answers = "", answersAt = ""
    static func write() {
        var now: [String: Any] = ["accessibility": state.accessibility, "screen": state.screen,
                                  "accessibility_refused": state.accessibilityRefused, "screen_refused": state.screenRefused,
                                  "microphone": mic(), "speech": speech()]
        let a = (try? JSONSerialization.data(withJSONObject: now, options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        if a != answers { answers = a; answersAt = iso.string(from: Date()) }
        now["asked"] = lastAsk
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
        if what == "accessibility" || what == "screen" { watchUntil = Date().addingTimeInterval(600); lookedAt = .distantPast }
        request(what)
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
        }
        tick()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in tick() }
    }
}
