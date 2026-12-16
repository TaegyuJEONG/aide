/// The Claude Code that Aide runs, or nil. An installed copy: the one the installer found (standard installer, npm or
/// Homebrew), written into the app and signed with it. A build from the repo has no such file: ~/.local/bin/claude, and only
/// a real Claude Code under ~/.local/share/claude/versions. Never taken from the arguments or the environment.
func claudePath() -> String? {
    let fm = FileManager.default
    if let f = Bundle.main.url(forResource: "claude-path", withExtension: nil), let s = try? String(contentsOf: f, encoding: .utf8) {
        let path = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if path.hasPrefix("/"), fm.isExecutableFile(atPath: path) { return path }
    }
    let home = fm.homeDirectoryForCurrentUser.path
    let bin = URL(fileURLWithPath: home + "/.local/bin/claude").resolvingSymlinksInPath().path
    return bin.hasPrefix(home + "/.local/share/claude/versions/") && fm.isExecutableFile(atPath: bin) ? bin : nil
}

// Claude Code 사용량 (5시간 · 주간 · 모델별 한도): 에이드 상자의 "사용량" 단추 (2026-12-10).
// 출처는 Claude Code의 /usage 하나다. 모델을 부르지 않아 토큰이 들지 않고 몇 초 걸린다. 로그인 정보는 Claude Code가 읽는다.
// 글을 읽는 계산(parse)은 창과 상관없다: scripts/test-claude-usage.mts
import Foundation

struct UsageRow: Equatable, Identifiable {
    var model: String?      // nil = 5시간 한도, "all models" = 주간 전체, 그 밖은 모델 이름
    var percent: Int
    var resets: String      // "Dec 10 at 3pm" (Claude Code가 쓴 글에서 시간대 괄호를 뺀 것)
    var id: String { model ?? "session" }
}

enum ClaudeUsage {
    static func parse(_ text: String) -> [UsageRow] {
        let re = try! NSRegularExpression(pattern: #"^Current (?:session|week \((.+?)\)): (\d+)% used(?: · (?!resets)[^·]+?)*(?: · resets (.+?))?(?: \([^()]*\))?\s*$"#, options: [.anchorsMatchLines])
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { m in
            func part(_ i: Int) -> String? { m.range(at: i).location == NSNotFound ? nil : ns.substring(with: m.range(at: i)) }
            return UsageRow(model: part(1), percent: Int(part(2) ?? "") ?? 0, resets: part(3) ?? "")
        }
    }

    /// "Dec 10 at 3pm" → "12/10 15:00". 모르는 꼴은 그대로
    static func koreanTime(_ s: String) -> String {
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let re = try! NSRegularExpression(pattern: #"^(?:([A-Z][a-z]{2}) (\d{1,2})(?:,? at |, ))?(\d{1,2})(?::(\d{2}))?(am|pm)$"#)
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return s }
        func part(_ i: Int) -> String? { m.range(at: i).location == NSNotFound ? nil : ns.substring(with: m.range(at: i)) }
        let hour = (Int(part(3) ?? "") ?? 0) % 12 + (part(5) == "pm" ? 12 : 0)
        let time = String(format: "%d:%@", hour, part(4) ?? "00")
        guard let mon = part(1), let i = months.firstIndex(of: mon), let day = part(2) else { return time }
        return "\(i + 1)/\(day) \(time)"
    }

    /// Claude Code에게 /usage를 물어본다 (뒤에서). 못 읽으면 nil
    static func fetch(_ done: @escaping ([UsageRow]?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            guard let bin = claudePath() else { return done(nil) }
            let p = Process(), out = Pipe()
            p.executableURL = URL(fileURLWithPath: bin)
            p.arguments = ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config"]
            p.currentDirectoryURL = URL(fileURLWithPath: NSTemporaryDirectory())
            var env = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("CLAUDE") }
            // an npm Claude Code is a script that needs the node next to it
            env["PATH"] = (bin as NSString).deletingLastPathComponent + ":" + (env["PATH"] ?? "/usr/bin:/bin")
            p.environment = env
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = out
            p.standardError = FileHandle.nullDevice
            guard (try? p.run()) != nil else { return done(nil) }
            let stop = DispatchWorkItem { if p.isRunning { p.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + 30, execute: stop)
            let data = out.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            stop.cancel()
            let text = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["result"] as? String
            let rows = parse(text ?? "")
            done(rows.isEmpty ? nil : rows)
        }
    }
}
