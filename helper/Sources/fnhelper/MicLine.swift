import Foundation

/// A single queue that turns the mic on and off in order, and that queue's recorder. Jobs have a time limit.
///
/// Turning on the mic (AVAudioEngine.inputNode → GetHWFormat), started on key press, never finished inside macOS. Turning it off and
/// sending "up" were waiting behind it in the same queue, so the release signal never went out, and for over 10 minutes Aide thought the user was still speaking and
/// held back everything it had to say. The box showed only "Transcribing… / Thinking".
///
/// - If a job doesn't finish within limit seconds, that queue is discarded: every job waiting in it immediately gets done(nil), and a new queue and a new recorder are created.
/// - If a job in a discarded queue finishes late, that queue's recorder is turned off (so the mic isn't left on).
/// - While a discarded queue hasn't returned yet, out is set: during that time the caller doesn't turn the mic on anew (so stuck threads don't pile up).
///
/// run, done, and all state are handled only on main. Only work runs on the queue's thread.
final class MicLine<R: AnyObject> {
    private final class Line {
        let q = DispatchQueue(label: "aide.audio")
        let r: R
        var dropped = false, back = false
        var waiting: [Int: () -> Void] = [:]   // Still unfinished job: what to call when the line is discarded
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

    /// The recorder of the current line
    var rec: R { line.r }
    /// The current line has a job that is not finished yet (e.g. the mic is still turning on)
    var busy: Bool { !line.waiting.isEmpty }
    /// A discarded line has not come back yet: this app's mic cannot be used
    var out: Bool { stuck > 0 }

    /// Puts a job on the line. done(result) when it finishes, done(nil) if it does not finish within limit seconds or the line is discarded. done is called only once.
    func run<T>(_ what: String, _ work: @escaping (R) -> T, done: @escaping (T?) -> Void = { _ in }) {
        let l = line
        seq += 1
        let id = seq
        l.waiting[id] = { done(nil) }
        l.q.async {
            let v = work(l.r)
            DispatchQueue.main.async {
                if l.dropped {
                    // The job of a discarded line finished late: turn off that recorder and report that the mic can be used again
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
