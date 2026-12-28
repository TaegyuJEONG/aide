// What macOS really allows this app, for Perms.swift. Three things made the plain answer wrong on 2026-12-24:
//  - macOS keeps a permission together with WHO signed the app. The list in System Settings showed Aide switched on, but the
//    entry was made for an earlier build with another signature, so macOS refused this one. Switching it off and on, or
//    restarting Aide, does not renew such an entry: only removing it (the minus button) does. macOS has no call that tells
//    "off" from "on for another build", but it writes one line in its log each time, and that line is read here (`refused`).
//  - CGPreflightScreenCaptureAccess can keep its first answer for the life of a process, and this app runs for days. So when
//    the answer is no, a new process of the same app (--perms) is asked. Pictures are taken by a new process too
//    (--capture), so what it says is what Aide can do now.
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

    /// The whole answer. Slow (a new process, and under a second for the log): never on the main thread.
    static func look() -> State {
        var a = own()
        if a.accessibility && a.screen { return State(accessibility: true, screen: true) }
        if let f = fresh() { a.accessibility = a.accessibility || f.accessibility; a.screen = a.screen || f.screen }
        var s = State(accessibility: a.accessibility, screen: a.screen)
        if a.accessibility && a.screen { return s }
        // the questions just asked are in the log now, if macOS refused them because of the signature
        let text = log(15) ?? ""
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

    /// nil when it cannot be read (macOS lets only an administrator read the log): then nothing is claimed
    static func systemLog(_ seconds: Int) -> String? {
        run("/usr/bin/log", ["show", "--style", "compact", "--last", "\(seconds)s", "--predicate",
                             "process == \"tccd\" AND eventMessage BEGINSWITH \"Failed to match existing code requirement for subject \(me) \""], limit: 10)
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
