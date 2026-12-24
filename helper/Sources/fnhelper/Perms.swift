// First run, "Let Aide see what you see" (first-version spec 8.5; Command Center cc/firstrun.py and cc/welcome.html).
// Only this app can tell what macOS allowed it, and only this app can ask: the permissions belong to Aide.app, not to
// Command Center. So every 2 seconds it writes what it has to <Aide home>/me/permissions.json (only when it changed),
// and when the welcome page's "Show me the switch" writes me/permissions-ask.json, it asks macOS once, which puts Aide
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

    /// The welcome page's first step says why before the Mac asks (cc/welcome.html asks through permissions-ask.json). While
    /// that step is on and the page has been shown, a press on the talk key does not bring up the Mac's questions by itself.
    static func welcomeAsks() -> Bool {
        guard let d = try? Data(contentsOf: me.appendingPathComponent("first-run.json")),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return false }
        return o["step"] as? String == "voice" && o["started_at"] != nil
    }

    /// The first step's screen opens on the talk key, but this app holds that key, so the page may never see it: note the
    /// press and the release in me/first-run-key.json, which the page reads. Only a press on the voice step is noted.
    static var keyNoted = false
    static func talkKey(held: Bool) {
        if held {
            guard let d = try? Data(contentsOf: me.appendingPathComponent("first-run.json")),
                  let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], o["step"] as? String == "voice" else { return }
        } else if !keyNoted { return }
        keyNoted = held
        if let data = try? JSONSerialization.data(withJSONObject: ["held": held, "at": iso.string(from: Date())]) {
            try? data.write(to: me.appendingPathComponent("first-run-key.json"), options: .atomic)
        }
    }

    static func tick() {
        // Screen Recording reads true only after Aide restarts once ("Quit & Reopen"): that is how macOS works
        let now: [String: Any] = ["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(),
                                  "microphone": mic(), "speech": speech()]
        if let d = try? JSONSerialization.data(withJSONObject: now, options: [.sortedKeys]),
           let key = String(data: d, encoding: .utf8), key != lastWritten || !FileManager.default.fileExists(atPath: me.appendingPathComponent("permissions.json").path) {
            var out = now
            out["at"] = iso.string(from: Date())
            if let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .prettyPrinted]) {
                try? FileManager.default.createDirectory(at: me, withIntermediateDirectories: true)
                if (try? data.write(to: me.appendingPathComponent("permissions.json"), options: .atomic)) != nil { lastWritten = key }
            }
        }
        // An ask from the welcome page: once per ask, and only a fresh one (an old file does not ask again after a restart)
        guard let d = try? Data(contentsOf: me.appendingPathComponent("permissions-ask.json")),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let what = o["ask"] as? String, let at = o["at"] as? String, at != lastAsk else { return }
        lastAsk = at
        guard let when = iso.date(from: at), Date().timeIntervalSince(when) < 60 else { return }
        if what == "accessibility" {
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        } else if what == "screen" {
            _ = CGRequestScreenCaptureAccess()
        } else if what == "microphone" {
            // the voice step: the Mac's Allow box for the microphone, then the one for turning speech into words (a "no" to
            // the second one does not stop talking, see main.swift talkAllowed)
            AVCaptureDevice.requestAccess(for: .audio) { _ in
                if SFSpeechRecognizer.authorizationStatus() == .notDetermined { SFSpeechRecognizer.requestAuthorization { _ in } }
            }
        }
    }

    static func start() {
        tick()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in tick() }
    }
}
