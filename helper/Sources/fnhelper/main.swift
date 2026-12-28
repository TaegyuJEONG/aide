// Push-to-talk on F18 (right command remapped by src/talk-key.ts): records the mic while the hotkey is held, transcribes it on-device (macOS Speech, ko-KR)
// and prints one JSON line per event.
//   {"event":"down"}
//   {"event":"up","audio":"/abs/path.wav","ms":1234}
//   {"event":"text","text":"...","audio":"/abs/path.wav","ms":321}   (ms = recognition time)
//   fnhelper --transcribe file.wav   → transcribes one file and exits (no fn, for testing)
// Needs Microphone and Speech Recognition permission (no Accessibility: the hotkey uses Carbon).
import AppKit
import Carbon
import AVFoundation
import Speech
import ApplicationServices
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ obj: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: obj)
    print(String(data: data, encoding: .utf8)!)
}

/// Records slow operations in the helper log (data/fn-helper.log): to see where it got stuck when the response after a press is slow
func took(_ what: String, since t0: Date, over ms: Double = 15) {
    let d = Date().timeIntervalSince(t0) * 1000
    if d >= ms { FileHandle.standardError.write(String(format: "[took] %@ %.0fms\n", what, d).data(using: .utf8)!) }
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

let cacheDir = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Caches/aide")
try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)

final class Recorder {
    // Created anew for every recording. If the audio device (sample rate) changes, the old engine's format no longer matches,
    // and installTap terminates the app with an exception ("format.sampleRate == hwFormat.sampleRate").
    private var engine = AVAudioEngine()
    private var file: AVAudioFile?
    private var url: URL?
    private var started = Date()
    /// Whether even one chunk of sound has come in from the microphone. If still false after listening is turned on, the microphone is dead
    /// (2026-11-26: spoke for 94 seconds but the recording file was empty. The box kept saying "listening").
    private(set) var gotAudio = false
    private(set) var startError: String?
    /// Whether a tap was installed on this engine. Merely touching the inputNode of an engine that was never turned on rereads the audio device (the call that can hang).
    private var tapped = false
    /// What macOS heard while the user was speaking (captions · a backup to salvage from when dictation of a long utterance is cut off)
    var macLive = ""

    /// echoGuard: if the user cut in while Aide was speaking, discard incoming sound until that voice stops (seconds).
    /// Otherwise Aide's words from the speaker get dictated into my speech field.
    func start(echoGuard: Double = 0) {
        gotAudio = false
        macLive = ""
        startError = nil
        engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.inputFormat(forBus: 0) // The microphone's actual format at this very moment
        guard format.sampleRate > 0, format.channelCount > 0 else { return }
        // Saved in the microphone's original format as is (it used to be converted directly to 16kHz, but the sound got damaged and recognition failed).
        // SFSpeechRecognizer reads any format.
        let url = cacheDir.appendingPathComponent("utt-\(Int(Date().timeIntervalSince1970 * 1000)).caf")
        guard let file = try? AVAudioFile(forWriting: url, settings: format.settings,
                                          commonFormat: format.commonFormat, interleaved: format.isInterleaved)
        else { return }
        self.file = file
        self.url = url
        // Live captions while speaking (macOS recognition, for display). The final dictation is done by Whisper.
        let live = SFSpeechAudioBufferRecognitionRequest()
        live.shouldReportPartialResults = true
        if let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable {
            if rec.supportsOnDeviceRecognition { live.requiresOnDeviceRecognition = true }
            // macOS recognition drops the earlier speech and starts over after a short pause. Then only the last sentence is left in the field.
            // When we notice it has started over (the first segment's time gets pushed back, or the text suddenly gets much shorter and the beginning differs), we keep the earlier speech attached.
            var kept = "", last = "", firstAt: TimeInterval = -1
            liveTask = rec.recognitionTask(with: live) { result, _ in
                guard fnDown, let tr = result?.bestTranscription, !tr.formattedString.isEmpty else { return } // Discard captions that arrive late, after the key is released
                let t = tr.formattedString
                let at = tr.segments.first?.timestamp ?? 0
                let shrank = t.count < last.count * 6 / 10 && !last.hasPrefix(String(t.prefix(2)))
                if !last.isEmpty, (firstAt >= 0 && at > firstAt + 0.3) || shrank {
                    // Sometimes it has not started over but has only trimmed a bit off the front: if the beginning of the new text is inside the previous text, keep only the part before it.
                    // (2026-12-07: keeping all of it made the same phrase go in twice, as in "only when using, only when using")
                    let head = String(t.prefix(8))
                    let before = head.count >= 4 ? last.range(of: head).map { String(last[..<$0.lowerBound]).trimmingCharacters(in: .whitespaces) } : nil
                    let add = before ?? last
                    if !add.isEmpty { kept = kept.isEmpty ? add : kept + " " + add }
                }
                firstAt = at; last = t
                let heard = kept.isEmpty ? t : kept + " " + t
                // While Claude Code is listening, we don't write into the field for my words: that field is filled with the words Claude Code heard (the companion does it through ui.json).
                // macOS captions erase their guesses and rewrite them, so the user thinks they were not understood (2026-12-05). Kept only as a fallback.
                DispatchQueue.main.async {
                    self.macLive = heard
                    if !Overlay.shared.state.ccEars { Overlay.shared.set(mode: "listening", heard: heard) }
                }
            }
        }
        self.live = live
        let keepFrom = Date().addingTimeInterval(echoGuard)
        var first = true
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            if first { first = false; DispatchQueue.main.async { self?.gotAudio = true } }
            if Date() >= keepFrom {
                try? file.write(from: buffer)
                live.append(buffer)
            }
            if let ch = buffer.floatChannelData?[0] {
                var sum: Float = 0
                for i in 0..<Int(buffer.frameLength) { sum += ch[i] * ch[i] }
                let rms = sqrt(sum / Float(max(1, buffer.frameLength)))
                Overlay.shared.setLevel(min(1, Double(rms) * 12))
            }
        }
        tapped = true
        started = Date()
        do { try engine.start() } catch { startError = error.localizedDescription }
    }

    /// Prepare only the audio device, without recording (so the first recording doesn't start late)
    func warm() {
        let t0 = Date()
        let e = AVAudioEngine()
        _ = e.inputNode.inputFormat(forBus: 0)
        e.prepare()
        took("mic warm-up (no recording)", since: t0, over: 0)
    }

    private var live: SFSpeechAudioBufferRecognitionRequest?
    private var liveTask: SFSpeechRecognitionTask?

    // Returns the file and duration, or nil when nothing usable was recorded.
    func stop(discard: Bool = false) -> (URL, Int)? {
        if tapped {
            tapped = false
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        live?.endAudio()
        liveTask?.cancel()
        live = nil
        liveTask = nil
        if discard, let url { try? FileManager.default.removeItem(at: url); self.url = nil; file = nil; return nil }
        file = nil
        guard let url else { return nil }
        self.url = nil
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        if ms < 300 {
            try? FileManager.default.removeItem(at: url)
            return nil
        }
        return (url, ms)
    }
}

// Find the project's config/vocabulary.json relative to the app bundle location (helper/build/Fnhelper.app)
// Order: VS_PROJECT → Resources/project-root written into the app at build time → the folder above, if the app is inside helper/build → ~/.aide/app/core (the installed layout)
let projectDir: String = {
    if let v = ProcessInfo.processInfo.environment["VS_PROJECT"] { return v }
    let fm = FileManager.default
    if let f = Bundle.main.resourceURL?.appendingPathComponent("project-root"),
       let t = try? String(contentsOf: f, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
       fm.fileExists(atPath: t + "/config") { return t }
    let up = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    if fm.fileExists(atPath: up + "/config") { return up }
    // The release zip (scripts/release/build.mjs): Aide.app sits next to core/, and the installer unpacks it into ~/.aide/app.
    let beside = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("core").path
    if fm.fileExists(atPath: beside + "/config") { return beside }
    let home = ProcessInfo.processInfo.environment["HOME"] ?? fm.homeDirectoryForCurrentUser.path
    let installed = home + "/.aide/app/core"
    return installed
}()

// --perms: what macOS allows this app right now, for the long-running app (PermCheck.swift). Asks for nothing.
if CommandLine.arguments.contains("--perms") {
    let a = PermCheck.own()
    emit(["accessibility": a.accessibility, "screen": a.screen])
    exit(0)
}

// --check: the start-up check. Says which folder the app found and what macOS has granted, asks for nothing, and exits
// (0 when the Aide code folder was found). The release build and the installer run it from the unpacked folder.
if CommandLine.arguments.contains("--check") {
    let info = Bundle.main.infoDictionary ?? [:]
    func av(_ s: AVAuthorizationStatus) -> String { s == .authorized ? "granted" : s == .notDetermined ? "not asked" : "denied" }
    func sp(_ s: SFSpeechRecognizerAuthorizationStatus) -> String { s == .authorized ? "granted" : s == .notDetermined ? "not asked" : "denied" }
    let found = FileManager.default.fileExists(atPath: projectDir + "/config")
    emit(["event": "check", "ok": found, "app": Bundle.main.bundlePath, "bundle": info["CFBundleIdentifier"] as? String ?? "",
          "version": info["CFBundleShortVersionString"] as? String ?? "", "code": projectDir, "codeFound": found,
          "home": ProcessInfo.processInfo.environment["HOME"] ?? "",
          "microphone": av(AVCaptureDevice.authorizationStatus(for: .audio)),
          "speech": sp(SFSpeechRecognizer.authorizationStatus()),
          "accessibility": AXIsProcessTrusted() ? "granted" : "not granted",
          "screen": CGPreflightScreenCaptureAccess() ? "granted" : "not granted"])
    exit(found ? 0 : 2)
}
// The default words are in the code folder, my words are in ~/.aide/config (nothing is written to the code folder)
let vocabPaths: [String] = {
    let env = ProcessInfo.processInfo.environment
    let data = env["AIDE_HOME"] ?? (env["HOME"] ?? FileManager.default.homeDirectoryForCurrentUser.path) + "/.aide"
    return [projectDir + "/config/vocabulary.json", data + "/config/vocabulary.json"]
}()
let locale = Locale(identifier: ProcessInfo.processInfo.environment["VS_LOCALE"] ?? "en-US")

func transcribe(_ url: URL, done: @escaping (String?, String?) -> Void) {
    guard let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable else {
        done(nil, "speech recognizer unavailable for \(locale.identifier)"); return
    }
    let req = SFSpeechURLRecognitionRequest(url: url)
    req.shouldReportPartialResults = false
    if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
    req.addsPunctuation = true
    // Give frequently used words as hints (project names, service names, etc.)
    var words: [String] = []
    for path in ProcessInfo.processInfo.environment["VS_VOCAB"].map({ [$0] }) ?? vocabPaths {
        if let data = FileManager.default.contents(atPath: path),
           let list = try? JSONSerialization.jsonObject(with: data) as? [String] { words += list }
    }
    if !words.isEmpty { req.contextualStrings = words }
    var finished = false
    rec.recognitionTask(with: req) { result, error in
        if finished { return }
        if let result, result.isFinal { finished = true; done(result.bestTranscription.formattedString, nil) }
        else if let error { finished = true; done(nil, error.localizedDescription) }
    }
}

func ensureSpeechPermission() {
    if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
        let sem = DispatchSemaphore(value: 0)
        SFSpeechRecognizer.requestAuthorization { _ in sem.signal() }
        sem.wait()
    }
    if SFSpeechRecognizer.authorizationStatus() != .authorized {
        emit(["event": "setup", "need": "speech_recognition"])
        Process.launchedProcess(launchPath: "/usr/bin/open",
            arguments: ["x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"])
        while SFSpeechRecognizer.authorizationStatus() != .authorized { Thread.sleep(forTimeInterval: 1) }
        emit(["event": "setup", "granted": "speech_recognition"])
    }
}

func emitText(_ url: URL, toDraft: Bool = false) {
    let t0 = Date()
    transcribe(url) { text, err in
        var ev: [String: Any] = ["event": "text", "text": text ?? "", "audio": url.path,
                                 "ms": Int(Date().timeIntervalSince(t0) * 1000)]
        if let err { ev["error"] = err }
        emit(ev)
        if !CommandLine.arguments.contains("--transcribe") {
            // Speech to be put into the input field (a recording started with the mic button) is not sent to Aide: don't switch to "Thinking", wait for the dictated text to arrive in the input field
            // While Claude Code is listening, macOS file dictation is not shown in the box: when the user paused and spoke again, only the last fragment ("하자", "let's") remained,
            // so it appeared first and then changed to the full sentence (2026-12-05). The companion decides what to show.
            if Overlay.shared.state.ccEars {}
            else if let text, !text.isEmpty { if !toDraft { Overlay.shared.set(mode: "thinking", heard: text, reply: "") } }
            else { Overlay.shared.set(mode: "idle", heard: L.t("(못 알아들었어요)", "(Didn't catch that)"), reply: "") }
        }
        if CommandLine.arguments.contains("--transcribe") { exit(text == nil ? 1 : 0) }
    }
}

// --osascript <file> [args...]: run a macOS automation script (JXA), such as window arrangement, under the Fnhelper name.
// The Accessibility permission attaches to the (stably signed) Fnhelper, so it only has to be allowed once even when Aide runs as an auto-start.
// Security: only scripts inside the Aide cache folder are run.
if let i = CommandLine.arguments.firstIndex(of: "--osascript"), i + 1 < CommandLine.arguments.count {
    let file = CommandLine.arguments[i + 1]
    let allowed = cacheDir.path + "/"
    guard URL(fileURLWithPath: file).standardized.path.hasPrefix(allowed) else {
        emit(["event": "osascript", "error": "script outside cache dir"]); exit(1)
    }
    if !AXIsProcessTrusted() { // silent: only "Show me the switch" makes macOS ask (Perms.swift)
        emit(["event": "osascript", "error": "accessibility_permission"]); exit(2)
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    p.arguments = ["-l", "JavaScript", file] + CommandLine.arguments[(i + 2)...]
    let out = Pipe(), err = Pipe()
    p.standardOutput = out; p.standardError = err
    try? p.run(); p.waitUntilExit()
    let o = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    let e = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    emit(["event": "osascript", "code": Int(p.terminationStatus), "out": o.trimmingCharacters(in: .whitespacesAndNewlines), "err": e.trimmingCharacters(in: .whitespacesAndNewlines)])
    exit(p.terminationStatus == 0 ? 0 : 1)
}

// --claude <cwd> [args...]: run a Claude Code work session as a child of Aide (architecture section 18).
// The Mac grants folder permissions based on "who started it at the very top": an Aide launched with open becomes the top, and the work session uses the permissions Aide has been given.
// stdin/stdout pass on, as is, the pipes (FIFOs) handed over with open --stdin/--stdout (exchanging stream-json).
// Security: the only executable is the Claude Code the user installed (claudePath, ClaudeUsage.swift). The caller cannot choose it: so that other programs cannot borrow Aide's permissions.
// --claude-pty <cwd> [args...]: does the same but gives Claude Code a terminal (pty). Claude Code's voice dictation (/voice)
// only runs in the conversation screen, so we make it a terminal with no screen (/usr/bin/script creates the pty and connects it to our pipes).
// The owner of the microphone permission is also Aide. The executable restriction is the same as for --claude.
let claudeFlag = CommandLine.arguments.firstIndex(of: "--claude") ?? CommandLine.arguments.firstIndex(of: "--claude-pty")
if let i = claudeFlag, i + 1 < CommandLine.arguments.count {
    let pty = CommandLine.arguments[i] == "--claude-pty"
    guard let bin = claudePath() else {
        FileHandle.standardError.write("claude not found\n".data(using: .utf8)!); exit(127)
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: pty ? "/usr/bin/script" : bin)
    p.currentDirectoryURL = URL(fileURLWithPath: CommandLine.arguments[i + 1])
    p.arguments = (pty ? ["-q", "/dev/null", bin] : []) + Array(CommandLine.arguments[(i + 2)...])
    // stdout/stderr are inherited as Aide received them. For stdin, we always put one pipe in place and copy through it:
    // - pty: the stdin handed over by open is a socket, so script cannot take it ("tcgetattr/ioctl: Operation not supported on socket").
    // - --claude: if Claude Code reads a named pipe (FIFO) directly, it never reads large messages that come after the first turn (turns with screenshots,
    //   over ~16 KB). The main one got stuck on "Thinking" (577 KB left in the channel). Reproduction: when it reads the FIFO
    //   directly, the second 300 KB message is not read within 60 seconds, and with an ordinary pipe (cat) in between, even 600 KB is read in 8 seconds.
    do {
        let pipe = Pipe()
        p.standardInput = pipe
        // read in a loop on its own thread, as cat does: a readabilityHandler on the FIFO fired once (the first 93 bytes) and
        // never again, and the 600 KB behind it stayed unread (measured 2026-12-16)
        let w = pipe.fileHandleForWriting
        Thread.detachNewThread {
            var buf = [UInt8](repeating: 0, count: 65536)
            while true {
                let n = read(0, &buf, buf.count)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { break }
                w.write(Data(buf[0..<n]))
            }
            try? w.close()
        }
    }
    signal(SIGTERM, SIG_IGN)
    let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    term.setEventHandler { p.terminate() }
    term.resume()
    p.terminationHandler = { exit($0.terminationStatus) }
    do { try p.run() } catch {
        FileHandle.standardError.write("\(error)\n".data(using: .utf8)!); exit(126)
    }
    dispatchMain()
}

if let i = CommandLine.arguments.firstIndex(of: "--desktop"), i + 1 < CommandLine.arguments.count {
    runDesktop(CommandLine.arguments[i + 1])
}

if let i = CommandLine.arguments.firstIndex(of: "--capture"), i + 1 < CommandLine.arguments.count {
    let m = CommandLine.arguments.firstIndex(of: "--max").flatMap { Int(CommandLine.arguments[$0 + 1]) } ?? 1600
    let mk = CommandLine.arguments.firstIndex(of: "--mark").flatMap { j -> CGPoint? in
        let v = CommandLine.arguments[j + 1].split(separator: ",").compactMap { Double($0) }
        return v.count == 2 ? CGPoint(x: v[0], y: v[1]) : nil
    }
    runCapture(out: CommandLine.arguments[i + 1], maxWidth: m, mark: mk)
}

if let i = CommandLine.arguments.firstIndex(of: "--transcribe"), i + 1 < CommandLine.arguments.count {
    ensureSpeechPermission()
    emitText(URL(fileURLWithPath: CommandLine.arguments[i + 1]))
    CFRunLoopRun()
}

// --demo-rec: show only the skill recording line and exit (without permissions or microphone). Start words → small line → steps pile up → end.
if CommandLine.arguments.contains("--demo-rec") {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    Overlay.shared.setup(controlPath: nil)
    let ui = Overlay.shared.apply
    let t0 = Date().timeIntervalSince1970 * 1000 - 12_000
    func rec(_ n: Int, _ steps: [[String: String]]) -> [String: Any] { ["started": t0, "count": n, "steps": steps] }
    let page = ["text": "www.linkedin.com/jobs/view/1234567890", "icon": "https://www.linkedin.com/favicon.ico#bg=ffffff&pad=2.5"]
    let more = ["text": L.t("…more 누르기", "Click …more"), "icon": "sf:cursorarrow.click"]
    let said = ["text": L.t("“이력서 보고 괜찮으면 apply 눌러”", "“If my resume fits, click apply”"), "icon": "sf:waveform"]
    let apply = ["text": L.t("Easy Apply 누르기", "Click Easy Apply"), "icon": "sf:cursorarrow.click"]
    let steps: [(Double, () -> Void)] = [
        (0.2, { ui(["mode": "speaking", "heard": L.t("지금부터 기억해 줘", "Record a skill"), "reply": L.t("기록 시작할게요. 끝나면 '됐어'라고 해 주세요.", "Recording. Say \"that's it\" when you're done."), "rec": rec(0, [])]) }),
        (2.5, { ui(["mode": "idle", "rec": rec(1, [page])]) }),
        (4.0, { ui(["mode": "idle", "rec": rec(2, [page, more])]) }),
        (5.5, { ui(["mode": "idle", "rec": rec(3, [page, more, said])]) }),
        (7.0, { ui(["mode": "idle", "rec": rec(4, [more, said, apply])]) }),
        (18.0, { ui(["mode": "speaking", "heard": L.t("됐어", "That's it"), "reply": L.t("4개 기록했어요.", "Got it. I recorded 4 steps.")]) }),
        (20.0, { ui(["mode": "idle"]) }),
        (23.0, { exit(0) }),
    ]
    let slow = Double(ProcessInfo.processInfo.environment["VS_DEMO_SLOW"] ?? "") ?? 1
    for (t, f) in steps { DispatchQueue.main.asyncAfter(deadline: .now() + t * slow, execute: f) }
    app.run()
}

// --demo: show the state changes of the top-right window without permissions or microphone, then exit.
// Feeds chunks of the same shape as ui.json through the same path (Overlay.apply): chip → open list → choose → close → memory record.
// With VS_DEMO_SLOW=3, 3 times slower (for taking screen captures). For English text, VS_LOCALE=en-US.
if CommandLine.arguments.contains("--demo") {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    Overlay.shared.setup(controlPath: nil)
    let slow = Double(ProcessInfo.processInfo.environment["VS_DEMO_SLOW"] ?? "") ?? 1
    let tastes = ["Lo-fi beats", "Jazz", "Classical", "Ambient", "Synthwave",
                  "Indie folk", "Deep house", "Film scores", "Bossa nova", "Post-rock"]
    let pick: [String: Any] = ["title": "Pick a music taste — say a number", "items": tastes]
    var picked = pick; picked["selected"] = 0
    let ui = Overlay.shared.apply
    let steps: [(Double, () -> Void)] = [
        (0.0, { ui(["mode": "listening", "heard": "", "reply": "", "tool": ""]) }),
        (1.5, { ui(["mode": "listening", "heard": "Put on some music for"]) }),
        (2.8, { ui(["mode": "thinking", "heard": "Put on some music for Acme work", "reply": "", "pack": "Acme", "role": "PM"]) }),
        (4.3, { ui(["mode": "speaking", "reply": "What are you in the mood for?", "pack": "Acme", "role": "PM", "list": pick]) }),
        // As if the talk key were pressed (same path as pressed()): a list that is being chosen from must remain
        (8.3, { Overlay.shared.set(mode: "listening", heard: "", reply: "", tool: "", clear: .utterance) }),
        (8.7, { Overlay.shared.set(mode: "listening", heard: "Number one") }),
        (9.3, { ui(["mode": "thinking", "heard": "Number one", "pack": "Acme", "role": "PM", "list": picked]) }),
        (10.8, { ui(["mode": "working", "tool": "Spotify: Lo-fi beats", "pack": "Acme", "role": "PM"]) }),
        // The whole answer is visible at once (dimmed) and darkens up to the sentence being spoken (said…sayTo): first sentence → second sentence
        (12.6, { ui(["mode": "speaking", "tool": "", "said": 0, "sayTo": 12,
                     "reply": "Lo-fi is on. I also set the job post location to Anywhere — you prefer remote roles.",
                     "pack": "Acme", "role": "PM",
                     "receipt": "Memory used · Acme · PM · Prefers remote roles → Anywhere"]) }),
        (14.2, { ui(["mode": "speaking", "tool": "", "said": 13, "sayTo": 84,
                     "reply": "Lo-fi is on. I also set the job post location to Anywhere — you prefer remote roles.",
                     "pack": "Acme", "role": "PM",
                     "receipt": "Memory used · Acme · PM · Prefers remote roles → Anywhere"]) }),
        (17.6, { ui(["mode": "idle", "pack": "Acme", "role": "PM",
                     "receipt": "Memory used · Acme · PM · Prefers remote roles → Anywhere"]) }),
        (24.5, { exit(0) }),
    ]
    for (t, f) in steps { DispatchQueue.main.asyncAfter(deadline: .now() + t * slow, execute: f) }
    var tick = 0.0
    Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
        tick += 0.05
        let listening = tick < 2.8 * slow || (tick > 8.3 * slow && tick < 9.3 * slow)
        Overlay.shared.setLevel(listening ? abs(sin(tick * 3)) * 0.8 : 0)
    }
    app.run()
}

var fnDown = false
/// Turning the microphone on and off is done in order on this queue (off the one that draws the screen). Turning the mic on takes 0.2 to 0.25 seconds
/// (measured 2026-11-26), and the screen froze during that time, so the box reacted late even when the talk key was pressed.
/// If a task does not finish within 15 seconds, the queue is abandoned and a new one is made (MicLine.swift). 15 seconds: of the 23 mic starts left in data/fn-helper.log,
/// the longest took 7.1 seconds, and of 80 pre-warms, 6.3 seconds (2026-12-07). At about twice that, a normal day is not treated as stuck.
/// When we tell the companion it was abandoned (mic_stuck), the companion relaunches this app at a quiet moment: a stuck thread cannot be ended from inside this app.
let mic = MicLine<Recorder>(limit: 15, make: { Recorder() }, close: { _ = $0.stop(discard: true) },
    onStuck: { what in
        FileHandle.standardError.write("[mic] \(what) did not finish in 15s: line dropped\n".data(using: .utf8)!)
        emit(["event": "mic_stuck", "what": what])
    },
    onBack: {
        FileHandle.standardError.write("[mic] the dropped line came back\n".data(using: .utf8)!)
        emit(["event": "mic_back"])
    })

// First-run setup: show the system prompt, open the right Settings pane, and wait until the user allows it.
// The agent reads {"event":"setup",...} lines and tells the user what to do.
func openSettings(_ anchor: String) {
    let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")!
    Process.launchedProcess(launchPath: "/usr/bin/open", arguments: [url.absoluteString])
}

func waitUntil(_ need: String, anchor: String, _ granted: () -> Bool) {
    if granted() { return }
    emit(["event": "setup", "need": need])
    openSettings(anchor)
    while !granted() { Thread.sleep(forTimeInterval: 1) }
    emit(["event": "setup", "granted": need])
}

// The microphone and speech recognition are asked the first time the key is held, not when Aide starts (first-version
// spec 8.5): a new user first sees the welcome, and the Mac's two questions come when they make sense (talkAllowed).
emit(["event": "ready"])
// Wake the microphone device in advance (recording is not turned on: the orange dot does not appear). On the first press after launch, the mic took
// 3 seconds to turn on (2026-11-26, measured twice. After that, 0.2 to 0.45 seconds). Don't wake it before permission is granted: waking it makes macOS ask first.
if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized { mic.run("mic warm-up") { $0.warm() } }

/// Whether the key may start listening now. The first time: the Mac asks for the microphone, then for speech recognition
/// (two dialogs back to back), Aide's card says what is happening, and the next hold talks. Denied: the card says where
/// the switch is and System Settings opens there. Speech recognition only shows the words live; a "no" there does not
/// stop talking (the words still come from Claude Code or Whisper).
var askingTalk = false
func talkAllowed() -> Bool {
    let micNow = AVCaptureDevice.authorizationStatus(for: .audio)
    if micNow == .authorized && SFSpeechRecognizer.authorizationStatus() != .notDetermined { return true }
    if askingTalk { return false }
    if micNow == .notDetermined || (micNow == .authorized && SFSpeechRecognizer.authorizationStatus() == .notDetermined) {
        if Perms.welcomeAsks() { return false }
        askingTalk = true
        emit(["event": "setup", "need": "microphone"])
        Overlay.shared.set(mode: "idle", reply: "Your Mac asks two things: may Aide use the microphone, and turn your speech into words. Click Allow both times, then hold the key again.")
        let afterSpeech = {
            DispatchQueue.main.async {
                askingTalk = false
                if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
                    emit(["event": "setup", "granted": "microphone"])
                    mic.run("mic warm-up") { $0.warm() }
                    Overlay.shared.set(mode: "idle", reply: "Thanks. Now hold the right Command key and talk.")
                } else {
                    Overlay.shared.set(mode: "idle", reply: "Aide can't hear you without the microphone. Hold the key again to see where to turn it on.")
                }
            }
        }
        AVCaptureDevice.requestAccess(for: .audio) { _ in
            if SFSpeechRecognizer.authorizationStatus() == .notDetermined { SFSpeechRecognizer.requestAuthorization { _ in afterSpeech() } }
            else { afterSpeech() }
        }
        return false
    }
    // The microphone was turned off before: macOS will not ask again, so show the switch.
    emit(["event": "setup", "need": "microphone"])
    Overlay.shared.set(mode: "idle", reply: "Aide can't use the microphone yet. In System Settings, under Microphone, turn on Aide. Then hold the key again.")
    openSettings("Privacy_Microphone")
    return false
}

// Shortcut: Carbon RegisterEventHotKey. No Accessibility permission is needed.

var downAt = Date()
var autoStop: DispatchWorkItem?
/// Whether this recording was started with the mic button in the input line (mouse). If so, when it ends the dictated text is not sent but put into the input field:
/// the user looks it over, fixes it, and sends it with the send button (same as Claude Code's dictation). A recording started with the right command is sent as soon as it is released.
var talkByClick = false
func pressed(byClick: Bool = false) {
    if fnDown { return }
    if !talkAllowed() { return }
    // If there is text in the input field (text put in up to where it was heard because dictation cut off, or half-written text), what is said with the right command is also appended after it:
    // sending right away would send only the latter part without the earlier text (2026-12-04, reason: what was heard so far must remain so the user can continue speaking)
    let toBox = byClick || !Overlay.shared.state.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    talkByClick = toBox
    Overlay.shared.state.talkByClick = toBox
    downAt = Date()
    // If pressed while Aide is speaking (interrupting), the sound while the voice is stopping is not dictated
    let echo = Overlay.shared.state.mode == "speaking" ? 0.9 : 0
    fnDown = true
    // The box reacts first: switch to the listening look and notify, then turn on the mic on the side queue
    emit(["event": "down"])
    // When the user starts speaking anew, clear the past memory record and any list already chosen from (keep a list that is still being chosen from)
    Overlay.shared.set(mode: "listening", heard: "", reply: "", tool: "", clear: .utterance)
    let t0 = Date()
    let mine = downAt
    // If the abandoned queue has not come back yet, don't turn on this app's mic (if it gets stuck again, only threads pile up). Claude Code does the listening.
    if !mic.out {
        mic.run("mic start", { r in
            r.start(echoGuard: echo)
            took("mic start (off the screen's thread)", since: t0, over: 400)
        }) { ok in
            // Count 2 seconds from when the mic turned on (counting from the press, a perfectly good mic would be considered dead on a day when turning it on took long)
            if ok != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { micCheck(mine, again: true) } }
        }
    }
    // End automatically so it doesn't stay stuck in the listening state forever even if the release event is missed (what was said until then is sent).
    // It used to be 90 seconds, but long speech got cut off midway. Talk mode is shown in the box and ends with one press, so it is extended to 10 minutes.
    let w = DispatchWorkItem { released() }
    autoStop = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 600, execute: w)
}
/** Listening was turned on but no sound is coming in from this app's mic. Listening is not turned off: try turning it on again once, and if there is still nothing, only notify.
 *  (2026-11-26: when it was made to turn off, the first words after a restart were wrongly canceled. Dictation is heard separately by Claude Code, so even if this app's mic
 *  is silent, the speech is heard. This app's recording is used only for the voice bars · live captions · fallback dictation.) */
func micCheck(_ mine: Date, again: Bool) {
    guard fnDown, downAt == mine, !mic.out, !mic.rec.gotAudio else { return }
    if again {
        mic.run("mic restart", { r in
            _ = r.stop(discard: true)
            r.start()
        }) { ok in
            if ok != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { micCheck(mine, again: false) } }
        }
        return
    }
    emit(["event": "mic_quiet", "error": mic.rec.startError ?? "no audio from the microphone"])
    // If Claude Code is listening, don't notify (the speech is being heard). Otherwise this recording is all there is, so notify.
    if !Overlay.shared.state.ccEars {
        Overlay.shared.showNotice(L.t("마이크에서 소리가 안 들어와요.", "No sound from the microphone."), seconds: 6)
    }
}
/** Discard the recording. Don't wait for it to finish: it used to wait on the queue here (sync), so a stuck mic task could freeze even the screen */
func stopMic() { mic.run("mic stop") { _ = $0.stop(discard: true) } }
/** The user started typing while we were listening: discard the recording and turn off talk mode (the box and the text being written stay as they are) */
func talkOffForTyping() {
    if !fnDown { return }
    autoStop?.cancel()
    fnDown = false
    stopMic()
    emit(["event": "cancel", "reason": "typing"])
    Overlay.shared.set(mode: "idle", heard: "")
}
/** When text is sent while listening: discard only the recording (the box stays, the text is about to be sent) */
func discardRecording() {
    autoStop?.cancel()
    fnDown = false
    stopMic()
    emit(["event": "cancel", "reason": "sent"]) // The companion also ends listening (if not told, it keeps thinking we are "Listening")
}
/** When pressed too briefly (a light tap like a shortcut): discard the recording and turn off */
func cancelled() {
    autoStop?.cancel()
    fnDown = false
    stopMic()
    emit(["event": "cancel"])
    Overlay.shared.set(mode: "idle", heard: "", reply: "", tool: "", clear: .utterance)
    Overlay.shared.hideNow()
}
func released() {
    if !fnDown { return }
    autoStop?.cancel()
    fnDown = false
    // Whether it was short is judged by the press duration (under 0.3 seconds, the hotkey handler has already sent it to cancelled()). It must not be judged by the length of this app's recording:
    // on the first press after launch the mic took 3 seconds to turn on, so if the user spoke and released during that time, the recording was 0 seconds and got canceled as "too short".
    // Claude Code's dictation had transcribed those words properly, but they were thrown away.
    let held = Int(Date().timeIntervalSince(downAt) * 1000)
    let toDraft = talkByClick
    // The captions shown in the box while speaking: if dictation of a long utterance fails, the coworker uses these to salvage what was heard up to that point (file dictation keeps only the last sentence)
    let shown = Overlay.shared.state.heard, mac = mic.rec.macLive
    let live = mac.count > shown.count ? mac : shown
    // If the mic is still starting up, turning it off is done on a side queue so the box does not freeze while waiting
    // When Claude Code is listening, leave the visible captions as they are: when the final text arrives, it replaces them in place (like Claude Code). "Transcribing…" only when there are no captions
    let cc = Overlay.shared.state.ccEars
    Overlay.shared.set(mode: toDraft ? "idle" : "thinking",
                       heard: cc && !shown.isEmpty ? nil : L.t("받아쓰는 중…", "Transcribing…"))
    /// Release signal. If there is no got, this app has no recording but the user did speak: report that it is finished so that what Claude Code heard gets used.
    /// Pass only a name tag instead of a recording file (the receiving side uses this name to pair it with the Claude Code dictation).
    func up(_ got: (URL, Int)?, why: String) {
        if let (url, ms) = got {
            var ev: [String: Any] = ["event": "up", "audio": url.path, "ms": max(ms, held)]
            if toDraft { ev["draft"] = true }
            if !live.isEmpty { ev["live"] = live }
            emit(ev)
            emitText(url, toDraft: toDraft)
        } else {
            let tag = cacheDir.appendingPathComponent("utt-\(Int(Date().timeIntervalSince1970 * 1000))-none.caf").path
            var ev: [String: Any] = ["event": "up", "audio": tag, "ms": held, "noAudio": true]
            if toDraft { ev["draft"] = true }
            if !live.isEmpty { ev["live"] = live }
            emit(ev)
            emit(["event": "text", "text": "", "audio": tag, "ms": 0, "error": why])
        }
    }
    // If the mic is still starting up (the queue is busy) or is stuck (out), do not keep the release signal waiting. A recording released while
    // the mic was starting up was 0 seconds long and got discarded before, too. 2026-12-07: starting never finished, so the stop and "up" queued behind it never got out.
    if mic.out || mic.busy {
        stopMic()
        up(nil, why: mic.out ? "Aide's own microphone is stuck" : "Aide's own microphone was still starting")
    } else {
        mic.run("mic stop", { $0.stop() }) { got in
            up(got ?? nil, why: got == nil ? "Aide's own microphone is stuck" : "no recording from Aide's own microphone")
        }
    }
}

// macOS's own "Quit & Reopen" starts a second Aide with no one reading it, while the engine starts its own again (the one
// that counts: it writes to a file). The second one steps aside, so the talk key is never held by an Aide nobody hears.
let pidFile = Perms.me.appendingPathComponent("app.pid")
var out = stat()
if fstat(1, &out) == 0 && (out.st_mode & S_IFMT) != S_IFREG {
    for _ in 0..<10 {
        Thread.sleep(forTimeInterval: 0.5)
        if let s = try? String(contentsOf: pidFile, encoding: .utf8), let p = pid_t(s), p != getpid(), kill(p, 0) == 0 { exit(0) }
    }
} else {
    try? FileManager.default.createDirectory(at: Perms.me, withIntermediateDirectories: true)
    try? String(getpid()).write(to: pidFile, atomically: true, encoding: .utf8)
}

var hotKeyRef: EventHotKeyRef?
var types = [
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
]
// How it works: one key just for talking (default F18 = the right command key remapped with hidutil)
//   It listens only while the key is held, and sends on release. Presses shorter than 0.3 seconds are ignored (a light tap, as with a shortcut).
// Do not do the work directly inside the handler; hand it to the main queue (holding up the handler makes it miss the next event).
InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
    let isRelease = GetEventKind(event) == UInt32(kEventHotKeyReleased)
    DispatchQueue.main.async {
        Perms.talkKey(held: !isRelease)
        if !isRelease { KeyHint.shared.pressed(); pressed() }
        else if fnDown { if Date().timeIntervalSince(downAt) < 0.3 { cancelled() } else { released() } }
    }
    return noErr
}, 2, &types, nil, nil)
let keyCode = UInt32(ProcessInfo.processInfo.environment["VS_HOTKEY_CODE"] ?? "") ?? UInt32(kVK_F18)
let hotKeyID = EventHotKeyID(signature: OSType(0x56535448), id: 1) // 'VSTH'
if RegisterEventHotKey(keyCode, UInt32(ProcessInfo.processInfo.environment["VS_HOTKEY_MODS"] ?? "") ?? 0, hotKeyID, GetApplicationEventTarget(), 0, &hotKeyRef) != noErr {
    fail(L.t("말하기 키(F18)를 등록하지 못했어요 (다른 앱이 쓰고 있을 수 있어요).", "Could not register the talk key (F18). Another app may be using it."))
}

// The file the coworker writes its state to: --ui <path> (default: the project's data/ui.json)
let uiPath: String = {
    if let i = CommandLine.arguments.firstIndex(of: "--ui"), i + 1 < CommandLine.arguments.count { return CommandLine.arguments[i + 1] }
    return projectDir + "/data/ui.json"
}()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Overlay.shared.setup(controlPath: uiPath)
Perms.start() // what macOS allowed, for the welcome page's "Let Aide see what you see" (Perms.swift)
// At startup, quietly show only the small box (circle + talk). Past utterances and startup guidance are not shown.
app.run()
