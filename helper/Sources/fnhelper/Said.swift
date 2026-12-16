// 에이드가 앞서 한 말 (2026-12-10, 이유: 읽는 중에 새 말로 바뀌거나 사라지면 커맨드 센터까지 가야 다시 볼 수 있었다).
// 에이드 상자의 ‹ › 로 넘겨 본다. 새 말이 오면 상자는 늘 새 말을 보인다 (2026-12-10 사용자): 못 읽은 것은 ‹ 로 돌아가 본다.
// 창과 상관없는 계산만 둔다: scripts/test-said-log.mts
import Foundation

struct SaidLog: Equatable {
    static let keep = 30
    private(set) var items: [String] = []
    private(set) var pin: Int?          // 지금 넘겨 보는 말. nil이면 지금 말(상자의 reply)

    init(_ items: [String] = []) { self.items = Array(items.suffix(Self.keep)) }

    var shown: String? { pin.map { items[$0] } }

    /// 상자에 온 말. 이어 붙는 글(문장이 늘어난다)은 같은 말이다. 새 말이 오면 넘겨 보기를 끝낸다.
    mutating func add(_ text: String) {
        guard !text.isEmpty, text != items.last else { return }
        if let last = items.last, text.hasPrefix(last) { items[items.count - 1] = text }
        else { items.append(text) }
        if items.count > Self.keep { items.removeFirst() }
        pin = nil
    }

    /// 지금 상자에 이 글(live)이 보일 때의 자리 (0부터). 지금 말이 없으면 맨 끝 다음.
    func at(live: String) -> Int { pin ?? (live.isEmpty ? items.count : max(0, items.count - 1)) }

    mutating func back(live: String) {
        let i = at(live: live)
        guard i > 0 else { return }
        pin = i - 1
    }

    /// 맨 끝까지 오면 넘겨 보기를 끝낸다 (지금 말을 다시 따라간다). 지금 말이 비어 있으면 마지막 말에 머문다 (놓으면 보일 글이 없다)
    mutating func forward(live: String) {
        guard let p = pin else { return }
        let last = items.count - 1
        if p + 1 < last { pin = p + 1 }
        else if live.isEmpty { pin = last }
        else { pin = nil }
    }

    mutating func release() { pin = nil }
}
