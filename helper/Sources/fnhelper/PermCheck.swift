// What macOS really allows this app, for Perms.swift. Three things made the plain answer wrong on 2026-12-24:
//  - macOS keeps a permission together with WHO signed the app. The list in System Settings showed Aide switched on, but the
//    entry was made for an earlier build with another signature, so macOS refused this one. Switching it off and on, or
//    restarting Aide, does not renew such an entry: only removing it (the minus button) does. macOS has no call that tells
//    "off" from "on for another build", but it writes one line in its log each time, and that line is read here (`refused`).
//  - CGPreflightScreenCaptureAccess can keep its first answer for the life of a process, and this app runs for days. So when
//    the answer is no, a new process of the same app (--perms) is asked. Pictures are taken by a new process too
//    (--capture), so what it says is what Aide can do now.
// And one more on 2026-12-29, on a Mac where two Aides had taken turns in ~/Applications/Aide.app:
//  - The Mac's pop-up helper runs for days and seems to remember which app was at a place. It saved the new Aide's Screen
//    Recording entry under the earlier app's id, so the new Aide had no row at all. `forgetPlaces` ends that helper (macOS
//    starts a new one by itself at the next question), and `savedElsewhere` reads in the log under whose id the entry went.
import ApplicationServices
import CoreGraphics
import Foundation

enum PermCheck {
    enum Service: String { case accessibility = "kTCCServiceAccessibility", screen = "kTCCServiceScreenCapture" }
    struct Answer: Equatable { var accessibility: Bool; var screen: Bool }
    /// refused: the switch in System Settings belongs to another build of Aide, so turning it on does nothing
    struct State: Equatable { var accessibility = false, screen = false, accessibilityRefused = false, screenRefused = false
        /// Screen Recording is switched on but this process has to be reopened to use it (set by Perms, never guessed)
        var screenWaits = false }

    // Where the answers come from. A test puts its own in (helper/tests/run.sh).
    static var own: () -> Answer = { Answer(accessibility: AXIsProcessTrusted(), screen: CGPreflightScreenCaptureAccess()) }
    static var fresh: () -> Answer? = freshProcess
    static var log: (_ seconds: Int) -> String? = systemLog
    static var dropOwn: (Service) -> Bool = resetOwn
    static var forgetPlaces: () -> Void = endPopUpHelper
    /// Refusals older than this belong to an entry that is gone
    static var cleanSince = Date.distantPast

    /// The whole answer. Slow (a new process, and under a second for the log): never on the main thread.
    static func look() -> State {
        var a = own()
        if a.accessibility && a.screen { return State(accessibility: true, screen: true) }
        if let f = fresh() { a.accessibility = a.accessibility || f.accessibility; a.screen = a.screen || f.screen }
        var s = State(accessibility: a.accessibility, screen: a.screen)
        if a.accessibility && a.screen { return s }
        // the questions just asked are in the log now, if macOS refused them because of the signature
        let text = log(Int(min(15, max(1, Date().timeIntervalSince(cleanSince))))) ?? ""
        s.accessibilityRefused = !a.accessibility && refused(.accessibility, in: text)
        s.screenRefused = !a.screen && refused(.screen, in: text)
        return s
    }

    static let me = Bundle.main.bundleIdentifier ?? "tech.talktoaide.aide"

    static func refused(_ service: Service, in text: String, app: String = me) -> Bool {
        text.split(separator: "\n").contains {
            $0.contains("Failed to match existing code requirement for subject \(app) and service \(service.rawValue)")
        }
    }

    /// The Mac saved an entry in this list for another app and none for this one. Only for the moment right after an ask
    static func savedElsewhere(_ service: Service, in text: String, app: String = me) -> Bool {
        let saved = text.split(separator: "\n").filter {
            $0.contains("Publishing <TCCDEvent") && $0.contains("service=\(service.rawValue),") && !$0.contains("type=Delete") }
        return !saved.isEmpty && !saved.contains { $0.contains("identifier=\(app)>") }
    }

    /// Takes this app's own entry out of one list. Only ever this app's id: no other app's switches, and nothing without a bundle
    private static func resetOwn(_ service: Service) -> Bool {
        guard let id = Bundle.main.bundleIdentifier else { return false }
        let reset = { run("/usr/bin/tccutil", ["reset", service == .screen ? "ScreenCapture" : "Accessibility", id], limit: 10) != nil }
        if reset() { return true }
        // "No such bundle identifier": macOS lost sight of this app (seen in the install tests). Show it the app and try once more
        _ = run("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", Bundle.main.bundlePath], limit: 10)
        Thread.sleep(forTimeInterval: 1)
        return reset()
    }
    private static func endPopUpHelper() { _ = run("/usr/bin/pkill", ["-U", "\(getuid())", "-x", "universalAccessAuthWarn"], limit: 3) }

    /// nil when it cannot be read (macOS lets only an administrator read the log): then nothing is claimed
    static func systemLog(_ seconds: Int) -> String? {
        run("/usr/bin/log", ["show", "--style", "compact", "--last", "\(seconds)s", "--predicate",
                             "process == \"tccd\" AND (eventMessage BEGINSWITH \"Failed to match existing code requirement for subject \(me) \" OR eventMessage BEGINSWITH \"Publishing <TCCDEvent\")"], limit: 10)
    }

    static func freshProcess() -> Answer? {
        guard let exe = Bundle.main.executablePath, let out = run(exe, ["--perms"], limit: 5),
              let line = out.split(separator: "\n").last?.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let ax = o["accessibility"] as? Bool, let sc = o["screen"] as? Bool else { return nil }
        return Answer(accessibility: ax, screen: sc)
    }

    private static func run(_ path: String, _ args: [String], limit: Double) -> String? {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args
        p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let stop = DispatchWorkItem { p.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + limit, execute: stop)
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit(); stop.cancel()
        return p.terminationStatus == 0 ? String(data: d, encoding: .utf8) : nil
    }
}
