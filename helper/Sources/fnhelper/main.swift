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

/// 오래 걸린 일을 헬퍼 로그(data/fn-helper.log)에 남긴다: 누른 뒤 반응이 늦을 때 어디서 걸렸는지 본다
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
    // 녹음할 때마다 새로 만든다. 오디오 장치(샘플레이트)가 바뀌면 예전 엔진의 형식이 맞지 않아
    // installTap이 예외로 앱을 종료시킨다 ("format.sampleRate == hwFormat.sampleRate").
    private var engine = AVAudioEngine()
    private var file: AVAudioFile?
    private var url: URL?
    private var started = Date()
    /// 마이크에서 소리 덩어리가 하나라도 들어왔는가. 듣기를 켠 뒤에도 false면 마이크가 죽은 것이다
    /// (2026-11-26: 94초를 말했는데 녹음 파일이 비어 있었다. 상자는 계속 "듣는 중"이었다).
    private(set) var gotAudio = false
    private(set) var startError: String?
    /// 이 엔진에 탭을 걸었는가. 켠 적 없는 엔진의 inputNode를 만지면 그것만으로 오디오 장치를 다시 읽는다 (걸릴 수 있는 그 호출).
    private var tapped = false
    /// 말하는 동안 macOS가 들은 말 (자막 · 긴 말의 받아쓰기가 끊겼을 때 살릴 예비)
    var macLive = ""

    /// echoGuard: 에이드가 말하는 중에 끼어들었으면, 그 목소리가 멎을 때까지(초) 들어온 소리를 버린다.
    /// 그러지 않으면 스피커의 에이드 말이 내 말 칸에 받아써진다.
    func start(echoGuard: Double = 0) {
        gotAudio = false
        macLive = ""
        startError = nil
        engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.inputFormat(forBus: 0) // 지금 이 순간 마이크의 실제 형식
        guard format.sampleRate > 0, format.channelCount > 0 else { return }
        // 마이크의 원래 형식 그대로 저장한다 (예전엔 16kHz로 직접 변환했는데 소리가 망가져 인식이 안 됐다).
        // SFSpeechRecognizer는 어떤 형식이든 읽는다.
        let url = cacheDir.appendingPathComponent("utt-\(Int(Date().timeIntervalSince1970 * 1000)).caf")
        guard let file = try? AVAudioFile(forWriting: url, settings: format.settings,
                                          commonFormat: format.commonFormat, interleaved: format.isInterleaved)
        else { return }
        self.file = file
        self.url = url
        // 말하는 동안 실시간 자막 (macOS 인식, 표시용). 최종 받아쓰기는 Whisper가 한다.
        let live = SFSpeechAudioBufferRecognitionRequest()
        live.shouldReportPartialResults = true
        if let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable {
            if rec.supportsOnDeviceRecognition { live.requiresOnDeviceRecognition = true }
            // macOS 인식은 잠깐 쉬면 앞의 말을 버리고 새로 시작한다. 그러면 칸에 마지막 문장만 남는다.
            // 새로 시작한 걸 알아채면(첫 조각의 시각이 뒤로 밀리거나, 글이 확 짧아지고 앞부분이 달라짐) 앞의 말을 붙여 둔다.
            var kept = "", last = "", firstAt: TimeInterval = -1
            liveTask = rec.recognitionTask(with: live) { result, _ in
                guard fnDown, let tr = result?.bestTranscription, !tr.formattedString.isEmpty else { return } // 손을 뗀 뒤 늦게 온 자막은 버린다
                let t = tr.formattedString
                let at = tr.segments.first?.timestamp ?? 0
                let shrank = t.count < last.count * 6 / 10 && !last.hasPrefix(String(t.prefix(2)))
                if !last.isEmpty, (firstAt >= 0 && at > firstAt + 0.3) || shrank {
                    // 새로 시작한 게 아니라 앞을 조금 덜어 낸 것일 때가 있다: 새 글의 첫머리가 지난 글 안에 있으면 그 앞까지만 붙여 둔다.
                    // (2026-12-07: 다 붙여 두어서 쓸 때만처럼 같은 구절이 두 번씩 들어갔다)
                    let head = String(t.prefix(8))
                    let before = head.count >= 4 ? last.range(of: head).map { String(last[..<$0.lowerBound]).trimmingCharacters(in: .whitespaces) } : nil
                    let add = before ?? last
                    if !add.isEmpty { kept = kept.isEmpty ? add : kept + " " + add }
                }
                firstAt = at; last = t
                let heard = kept.isEmpty ? t : kept + " " + t
                // Claude Code가 들을 때는 내 말 칸에 쓰지 않는다: 그 칸은 Claude Code가 들은 낱말로 채워진다 (동료가 ui.json으로).
                // macOS 자막은 추측을 지웠다 다시 써서, 사용자가 못 알아들은 줄 안다 (2026-12-05). 예비로만 둔다.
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

    /// 녹음 없이 오디오 장치만 준비한다 (첫 녹음이 늦게 켜지지 않게)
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

// 앱 번들 위치(helper/build/Fnhelper.app) 기준으로 프로젝트의 config/vocabulary.json을 찾는다
// 순서: VS_PROJECT → 빌드할 때 앱에 적어 둔 Resources/project-root → 앱이 helper/build 안에 있으면 그 위 → ~/.aide/app/core (설치한 모양)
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
// 기본 낱말은 코드 폴더에, 내 낱말은 ~/.aide/config에 있다 (코드 폴더에는 쓰지 않는다)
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
    // 자주 쓰는 단어를 힌트로 준다 (프로젝트 이름, 서비스 이름 등)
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
            // 입력칸에 넣을 말(마이크 버튼으로 켠 녹음)은 에이드에게 보내지 않는다: "생각 중"으로 바꾸지 않고, 받아쓴 글이 입력칸에 오길 기다린다
            // Claude Code가 들을 때는 macOS 파일 받아쓰기를 상자에 보이지 않는다: 쉬었다 말하면 마지막 조각("하자")만 남아서,
            // 그게 먼저 떴다가 전체 문장으로 바뀌었다 (2026-12-05). 무엇을 보일지는 동료가 정한다.
            if Overlay.shared.state.ccEars {}
            else if let text, !text.isEmpty { if !toDraft { Overlay.shared.set(mode: "thinking", heard: text, reply: "") } }
            else { Overlay.shared.set(mode: "idle", heard: L.t("(못 알아들었어요)", "(Didn't catch that)"), reply: "") }
        }
        if CommandLine.arguments.contains("--transcribe") { exit(text == nil ? 1 : 0) }
    }
}

// --osascript <file> [args...]: 창 배치 같은 macOS 자동화 스크립트(JXA)를 Fnhelper 이름으로 실행한다.
// 손쉬운 사용 권한이 (고정 서명된) Fnhelper에 붙어서, Aide가 자동 실행으로 돌아도 한 번만 허용하면 된다.
// 보안: Aide 캐시 폴더 안의 스크립트만 실행한다.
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

// --claude <cwd> [args...]: Claude Code 작업 세션을 Aide의 자식으로 실행한다 (아키텍처 18절).
// 맥은 폴더 권한을 "맨 위에서 누가 실행했는지"로 준다: open으로 켠 Aide가 맨 위가 되고, 작업 세션은 Aide가 받은 권한을 쓴다.
// stdin/stdout은 open --stdin/--stdout으로 넘긴 파이프(FIFO)를 그대로 물려준다 (stream-json 주고받기).
// 보안: 실행 파일은 사용자가 설치한 Claude Code만 (claudePath, ClaudeUsage.swift). 부르는 쪽이 고를 수 없다: 다른 프로그램이 Aide 권한을 빌리지 못하게.
// --claude-pty <cwd> [args...]: 같은 일을 하되 Claude Code에 터미널(pty)을 준다. Claude Code의 음성 받아쓰기(/voice)는
// 대화 화면에서만 돌아서, 화면 없는 터미널을 하나 만들어 준다 (/usr/bin/script가 pty를 만들고 우리 파이프와 잇는다).
// 마이크 권한의 주인도 Aide가 된다. 실행 파일 제한은 --claude와 같다.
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
    // stdout/stderr는 Aide가 받은 것을 그대로 물려받는다. stdin은 언제나 파이프 하나를 두고 옮겨 준다:
    // - pty: open이 넘겨준 stdin은 소켓이라 script가 받지 못한다 ("tcgetattr/ioctl: Operation not supported on socket").
    // - --claude: Claude Code가 이름 있는 파이프(FIFO)를 직접 읽으면, 첫 차례 뒤에 오는 큰 메시지(화면 사진이 든 차례,
    //   ~16 KB 넘게)를 영영 읽지 않는다. 메인이 "생각 중"에 멈췄다 (577 KB가 통로에 남음). 재현: FIFO를
    //   바로 읽게 하면 2번째 300 KB 메시지가 60초 안에 안 읽히고, 그 사이에 보통 파이프(cat)를 끼우면 600 KB도 8초에 읽힌다.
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

// --demo-rec: 스킬 녹화 줄만 보여주고 끝난다 (권한·마이크 없이). 시작 말 → 작은 줄 → 단계 쌓임 → 끝.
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

// --demo: 권한이나 마이크 없이 오른쪽 위 창의 상태 변화를 보여주고 끝난다.
// ui.json과 같은 모양의 덩어리를 같은 길(Overlay.apply)로 넣는다: 칩 → 목록 열기 → 고르기 → 닫기 → 기억 기록.
// VS_DEMO_SLOW=3 이면 3배 느리게 (화면 찍기용). 영어 글자는 VS_LOCALE=en-US.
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
        // 말하기 키를 누른 것처럼 (pressed()와 같은 길): 고르는 중인 목록은 남아야 한다
        (8.3, { Overlay.shared.set(mode: "listening", heard: "", reply: "", tool: "", clear: .utterance) }),
        (8.7, { Overlay.shared.set(mode: "listening", heard: "Number one") }),
        (9.3, { ui(["mode": "thinking", "heard": "Number one", "pack": "Acme", "role": "PM", "list": picked]) }),
        (10.8, { ui(["mode": "working", "tool": "Spotify: Lo-fi beats", "pack": "Acme", "role": "PM"]) }),
        // 대답은 전체가 한 번에 보이고(흐리게), 말하는 문장(said…sayTo)까지 진해진다: 첫 문장 → 둘째 문장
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
/// 마이크를 켜고 끄는 일은 이 줄에서 차례로 한다 (화면을 그리는 줄 밖). 마이크를 켜는 데 0.2~0.25초가 걸리는데
/// (2026-11-26에 쟀다), 그동안 화면이 멈춰서 말하기 키를 눌러도 상자가 늦게 반응했다.
/// 일이 15초 안에 안 끝나면 줄을 버리고 새로 만든다 (MicLine.swift). 15초: data/fn-helper.log에 남은 마이크 켜기 23번 중
/// 가장 오래 걸린 것이 7.1초, 미리 깨우기 80번 중 6.3초였다 (2026-12-07). 그 두 배쯤이면 멀쩡한 날을 걸린 것으로 보지 않는다.
/// 버렸다고 동료에게 알리면(mic_stuck) 동료가 조용할 때 이 앱을 새로 띄운다: 걸린 스레드는 이 앱 안에서 못 끝낸다.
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
// 마이크 장치를 미리 깨워 둔다 (녹음은 켜지 않는다: 주황 점이 뜨지 않는다). 켠 뒤 처음 누를 때 마이크가 켜지는 데
// 3초가 걸렸다 (2026-11-26, 두 번 쟀다. 그다음부터는 0.2~0.45초). 허락 전에는 깨우지 않는다: 깨우면 macOS가 먼저 묻는다.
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

// 단축키: Carbon RegisterEventHotKey. 손쉬운 사용 권한이 필요 없다.

var downAt = Date()
var autoStop: DispatchWorkItem?
/// 이번 녹음을 입력줄의 마이크 버튼(마우스)으로 켰는가. 그러면 끝낼 때 보내지 않고 받아쓴 글을 입력칸에 넣는다:
/// 보고 고친 뒤 보내기 버튼으로 보낸다 (Claude Code의 받아쓰기와 같다). 오른쪽 command로 켠 녹음은 떼면 바로 보낸다.
var talkByClick = false
func pressed(byClick: Bool = false) {
    if fnDown { return }
    if !talkAllowed() { return }
    // 입력칸에 글이 있으면(받아쓰기가 끊겨 들은 데까지 넣어 둔 글, 쓰다 만 글) 오른쪽 command로 한 말도 그 뒤에 잇는다:
    // 바로 보내면 앞의 글 없이 뒷말만 간다 (2026-12-04, 이유: 들은 데까지는 남아야 이어 말할 수 있다)
    let toBox = byClick || !Overlay.shared.state.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    talkByClick = toBox
    Overlay.shared.state.talkByClick = toBox
    downAt = Date()
    // 에이드가 말하는 중에 눌렀으면(끼어들기) 목소리가 멎는 동안의 소리는 받아쓰지 않는다
    let echo = Overlay.shared.state.mode == "speaking" ? 0.9 : 0
    fnDown = true
    // 상자가 먼저 반응한다: 듣는 모양으로 바꾸고 알린 다음, 마이크는 옆줄에서 켠다
    emit(["event": "down"])
    // 새로 말하기 시작하면 지난 기억 기록과 이미 고른 목록을 지운다 (고르는 중인 목록은 남긴다)
    Overlay.shared.set(mode: "listening", heard: "", reply: "", tool: "", clear: .utterance)
    let t0 = Date()
    let mine = downAt
    // 버린 줄이 아직 안 돌아왔으면 이 앱의 마이크는 켜지 않는다 (또 걸리면 스레드만 쌓인다). 말은 Claude Code가 듣는다.
    if !mic.out {
        mic.run("mic start", { r in
            r.start(echoGuard: echo)
            took("mic start (off the screen's thread)", since: t0, over: 400)
        }) { ok in
            // 마이크가 켜진 때부터 2초를 센다 (누른 때부터 세면, 켜는 데 오래 걸린 날 멀쩡한 마이크를 죽었다고 본다)
            if ok != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { micCheck(mine, again: true) } }
        }
    }
    // 뗌 이벤트를 놓쳐도 듣기 상태로 영영 굳지 않게 자동으로 끝낸다 (그때까지 말한 것은 보낸다).
    // 예전엔 90초였는데 길게 말하면 중간에 끊겼다. 말하기 모드는 상자에 표시되고 한 번 누르면 끝나므로 10분으로 늘린다.
    let w = DispatchWorkItem { released() }
    autoStop = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 600, execute: w)
}
/** 듣기를 켰는데 이 앱의 마이크에서 소리가 안 들어온다. 듣기를 끄지 않는다: 한 번 다시 켜 보고, 그래도 없으면 알리기만 한다.
 *  (2026-11-26: 끄게 했더니 재시작 뒤 첫 말이 잘못 취소됐다. 받아쓰기는 Claude Code가 따로 듣고 있어서, 이 앱의 마이크가
 *  조용해도 말은 들린다. 이 앱의 녹음은 목소리 막대 · 실시간 자막 · 예비 받아쓰기에만 쓰인다.) */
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
    // Claude Code가 듣고 있으면 알리지 않는다 (말은 들리고 있다). 아니면 이 녹음이 전부라서 알린다.
    if !Overlay.shared.state.ccEars {
        Overlay.shared.showNotice(L.t("마이크에서 소리가 안 들어와요.", "No sound from the microphone."), seconds: 6)
    }
}
/** 녹음을 버린다. 끝나기를 기다리지 않는다: 예전엔 여기서 줄을 기다려서(sync), 마이크 일이 걸리면 화면까지 멈출 수 있었다 */
func stopMic() { mic.run("mic stop") { _ = $0.stop(discard: true) } }
/** 듣는 중에 글을 쓰기 시작했다: 녹음을 버리고 말하기 모드를 끈다 (상자와 쓰던 글은 그대로) */
func talkOffForTyping() {
    if !fnDown { return }
    autoStop?.cancel()
    fnDown = false
    stopMic()
    emit(["event": "cancel", "reason": "typing"])
    Overlay.shared.set(mode: "idle", heard: "")
}
/** 듣는 중에 글을 보냈을 때: 녹음만 버린다 (상자는 그대로, 곧 글이 보내진다) */
func discardRecording() {
    autoStop?.cancel()
    fnDown = false
    stopMic()
    emit(["event": "cancel", "reason": "sent"]) // 동료도 듣기를 끝낸다 (안 알리면 계속 "듣는 중"으로 안다)
}
/** 너무 짧게 누른 경우(단축키처럼 살짝 누름): 녹음을 버리고 끈다 */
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
    // 짧은지는 누른 시간으로 본다 (0.3초 미만은 핫키 처리기가 이미 cancelled()로 보냈다). 이 앱의 녹음 길이로 보면 안 된다:
    // 켠 뒤 처음 누를 때 마이크가 켜지는 데 3초가 걸려서, 그동안 말하고 떼면 녹음이 0초라 "너무 짧음"으로 취소됐다.
    // Claude Code 받아쓰기는 그 말을 제대로 받아썼는데 버려졌다.
    let held = Int(Date().timeIntervalSince(downAt) * 1000)
    let toDraft = talkByClick
    // 말하는 동안 상자에 보인 자막: 긴 말의 받아쓰기가 실패하면 동료가 이것으로 들은 데까지를 살린다 (파일 받아쓰기는 마지막 문장만 남긴다)
    let shown = Overlay.shared.state.heard, mac = mic.rec.macLive
    let live = mac.count > shown.count ? mac : shown
    // 마이크가 아직 켜지는 중이면 기다리는 동안 상자가 멈추지 않게, 끄는 일은 옆줄에서 한다
    // Claude Code가 들을 때는 보이던 자막을 그대로 둔다: 최종 글이 오면 그 자리에서 바뀐다 (Claude Code처럼). 자막이 없을 때만 "받아쓰는 중…"
    let cc = Overlay.shared.state.ccEars
    Overlay.shared.set(mode: toDraft ? "idle" : "thinking",
                       heard: cc && !shown.isEmpty ? nil : L.t("받아쓰는 중…", "Transcribing…"))
    /// 뗌 신호. got이 없으면 이 앱의 녹음은 없지만 사용자는 말했다: Claude Code가 들은 것을 쓰도록 끝냈다고 알린다.
    /// 녹음 파일 대신 이름표만 넘긴다 (받는 쪽은 이 이름으로 Claude Code 받아쓰기를 짝짓는다).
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
    // 마이크가 아직 켜지는 중이거나(줄이 바쁨) 멈춰 있으면(out) 뗌 신호를 기다리게 하지 않는다. 켜지는 중에 뗀 녹음은 예전에도
    // 0초라 버려졌다. 2026-12-07: 켜기가 끝나지 않아 그 뒤에 선 끄기와 "up"이 영영 못 나갔다.
    if mic.out || mic.busy {
        stopMic()
        up(nil, why: mic.out ? "Aide's own microphone is stuck" : "Aide's own microphone was still starting")
    } else {
        mic.run("mic stop", { $0.stop() }) { got in
            up(got ?? nil, why: got == nil ? "Aide's own microphone is stuck" : "no recording from Aide's own microphone")
        }
    }
}

var hotKeyRef: EventHotKeyRef?
var types = [
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
]
// 동작 방식: 말하기 전용 키 하나 (기본 F18 = 오른쪽 command를 hidutil로 바꾼 키)
//   누르고 있는 동안만 듣고, 떼면 보낸다. 0.3초보다 짧게 누르면 무시한다 (단축키처럼 살짝 누른 경우).
// 처리기 안에서 바로 일하지 않고 main 큐로 넘긴다 (처리기를 붙잡으면 다음 이벤트를 놓친다).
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

// 동료가 상태를 쓰는 파일: --ui <path> (기본: 프로젝트의 data/ui.json)
let uiPath: String = {
    if let i = CommandLine.arguments.firstIndex(of: "--ui"), i + 1 < CommandLine.arguments.count { return CommandLine.arguments[i + 1] }
    return projectDir + "/data/ui.json"
}()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Overlay.shared.setup(controlPath: uiPath)
Perms.start() // what macOS allowed, for the welcome page's "Let Aide see what you see" (Perms.swift)
// 시작할 때는 작은 상자(원 + 말하기)만 조용히 띄운다. 지난 말이나 시작 안내는 보여 주지 않는다.
app.run()
