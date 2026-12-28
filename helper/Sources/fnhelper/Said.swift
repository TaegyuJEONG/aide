// What Aide said earlier (2026-12-10, reason: if it changed to a new utterance or disappeared while being read, you had to go to the command center to see it again).
// Page through it with ‹ › in the Aide box. When a new utterance arrives, the box always shows the new one (2026-12-10 user): go back with ‹ to see what you didn't read.
// Keep only calculations unrelated to the window here: scripts/test-said-log.mts
import Foundation

struct SaidLog: Equatable {
    static let keep = 30
    private(set) var items: [String] = []
    private(set) var pin: Int?          // The utterance currently being paged to. If nil, the current utterance (the box's reply)

    init(_ items: [String] = []) { self.items = Array(items.suffix(Self.keep)) }

    var shown: String? { pin.map { items[$0] } }

    /// An utterance that arrived in the box. Text that continues on (the sentence grows) is the same utterance. When a new utterance arrives, paging back ends.
    mutating func add(_ text: String) {
        guard !text.isEmpty, text != items.last else { return }
        if let last = items.last, text.hasPrefix(last) { items[items.count - 1] = text }
        else { items.append(text) }
        if items.count > Self.keep { items.removeFirst() }
        pin = nil
    }

    /// Position (from 0) when this text (live) is showing in the box now. If there is no current utterance, one past the end.
    func at(live: String) -> Int { pin ?? (live.isEmpty ? items.count : max(0, items.count - 1)) }

    mutating func back(live: String) {
        let i = at(live: live)
        guard i > 0 else { return }
        pin = i - 1
    }

    /// Reaching the very end ends paging back (follows the current utterance again). If the current utterance is empty, stays on the last one (letting go would leave no text to show)
    mutating func forward(live: String) {
        guard let p = pin else { return }
        let last = items.count - 1
        if p + 1 < last { pin = p + 1 }
        else if live.isEmpty { pin = last }
        else { pin = nil }
    }

    mutating func release() { pin = nil }
}
