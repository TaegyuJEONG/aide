import Foundation

/// 마이크를 켜고 끄는 일을 차례로 하는 줄 하나와 그 줄의 녹음기. 일에 시간 제한이 있다.
///
/// 누를 때 시작한 마이크 켜기(AVAudioEngine.inputNode → GetHWFormat)가 macOS 안에서 끝나지 않았다. 끄기와
/// "up" 보내기가 같은 줄에서 그 뒤에 서 있어서 뗌 신호가 영영 안 갔고, 에이드는 10분 넘게 사용자가 말하는 중으로 알고 모든 말을
/// 미뤘다. 상자에는 "받아쓰는 중… / 생각 중"만 보였다.
///
/// - 일이 limit초 안에 안 끝나면 그 줄을 버린다: 그 줄에서 기다리던 일은 모두 done(nil)을 바로 받고, 새 줄과 새 녹음기가 생긴다.
/// - 버린 줄의 일이 뒤늦게 끝나면 그 줄의 녹음기를 끈다 (마이크가 켜진 채 남지 않게).
/// - 버린 줄이 아직 안 돌아온 동안은 out이다: 부르는 쪽은 그동안 마이크를 새로 켜지 않는다 (걸린 스레드가 쌓이지 않게).
///
/// run과 done, 모든 상태는 main에서만 다룬다. work만 줄의 스레드에서 돈다.
final class MicLine<R: AnyObject> {
    private final class Line {
        let q = DispatchQueue(label: "aide.audio")
        let r: R
        var dropped = false, back = false
        var waiting: [Int: () -> Void] = [:]   // 아직 안 끝난 일: 줄을 버릴 때 부를 것
        init(_ r: R) { self.r = r }
    }
    private let limit: Double
    private let make: () -> R
    private let close: (R) -> Void
    private let onStuck: (String) -> Void
    private let onBack: () -> Void
    private var line: Line
    private var stuck = 0
    private var seq = 0

    init(limit: Double, make: @escaping () -> R, close: @escaping (R) -> Void,
         onStuck: @escaping (String) -> Void, onBack: @escaping () -> Void = {}) {
        self.limit = limit; self.make = make; self.close = close; self.onStuck = onStuck; self.onBack = onBack
        line = Line(make())
    }

    /// 지금 줄의 녹음기
    var rec: R { line.r }
    /// 지금 줄에 아직 안 끝난 일이 있다 (예: 마이크가 켜지는 중)
    var busy: Bool { !line.waiting.isEmpty }
    /// 버린 줄이 아직 안 돌아왔다: 이 앱의 마이크는 못 쓴다
    var out: Bool { stuck > 0 }

    /// 일을 줄에 넣는다. 끝나면 done(결과), limit초 안에 안 끝나거나 그 줄이 버려지면 done(nil). done은 한 번만 불린다.
    func run<T>(_ what: String, _ work: @escaping (R) -> T, done: @escaping (T?) -> Void = { _ in }) {
        let l = line
        seq += 1
        let id = seq
        l.waiting[id] = { done(nil) }
        l.q.async {
            let v = work(l.r)
            DispatchQueue.main.async {
                if l.dropped {
                    // 버린 줄의 일이 뒤늦게 끝났다: 그 녹음기를 끄고, 마이크를 다시 쓸 수 있다고 알린다
                    l.q.async { self.close(l.r) }
                    if !l.back { l.back = true; self.stuck -= 1; self.onBack() }
                    return
                }
                if l.waiting.removeValue(forKey: id) != nil { done(v) }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + limit) {
            guard !l.dropped, l.waiting[id] != nil else { return }
            l.dropped = true
            self.stuck += 1
            self.line = Line(self.make())
            let waiting = l.waiting.sorted { $0.key < $1.key }.map { $0.value }
            l.waiting = [:]
            self.onStuck(what)
            for w in waiting { w() }
        }
    }
}
