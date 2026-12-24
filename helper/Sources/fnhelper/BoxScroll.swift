import SwiftUI

// 상자가 화면 아래로 넘칠 때 (2026-12-08, 이유: 상자가 많아지면 스크롤한다).
// 내 상자와 에이드 상자(물음 · 답 버튼 · 보고 목록)는 제자리에 두고, 그 아래(역할 상자 · 메모 · 고르는 목록)만 스크롤한다.
// 문턱은 개수가 아니라 화면에 남은 높이다: 다 들어가면 스크롤할 것이 없고 예전과 같은 모양이다.

/// 상자 둘레의 빈 자리 (그림자 · 윗변 탭 · 오른쪽 위 단추가 나가는 곳). 스크롤은 밖을 잘라서, 이만큼을 스크롤 안에 둔다.
let boxSide: CGFloat = 14, boxGap: CGFloat = 18
let foldedGap: CGFloat = 6 // 한 줄로 접힌 역할 카드끼리의 틈

/// 스크롤하는 꼬리 칸의 표시
private struct ScrollTailKey: LayoutValueKey { static let defaultValue = false }
extension View {
    func scrollTail() -> some View { layoutValue(key: ScrollTailKey.self, value: true) }
}

/// 위에서부터 오른쪽에 맞춰 쌓고, 꼬리 칸(스크롤)에는 남은 높이만 준다.
/// 꼬리 칸의 글(BoxScroll)은 위아래 boxGap · 좌우 boxSide의 빈 자리를 스스로 갖는다: 윗 틈은 위 상자와의 간격이고,
/// 아랫자리와 옆자리는 바깥 여백 위에 겹쳐 놓는다 (그래서 창 크기는 스크롤이 없을 때와 같다).
struct PinnedStack: Layout {
    /// 이 묶음과 그 아래 여백(boxGap)에 쓸 수 있는 높이
    var room: CGFloat

    private func measure(_ subviews: Subviews) -> (sizes: [CGSize], total: CGSize) {
        var sizes: [CGSize] = [], used: CGFloat = 0, width: CGFloat = 0, heads = 0
        for v in subviews where !v[ScrollTailKey.self] {
            let s = v.sizeThatFits(.unspecified)
            used += s.height + (heads > 0 ? boxGap : 0)
            width = max(width, s.width)
            heads += 1
        }
        var height = used
        for v in subviews {
            if !v[ScrollTailKey.self] { sizes.append(v.sizeThatFits(.unspecified)); continue }
            let ideal = v.sizeThatFits(.unspecified)
            let h = min(ideal.height, max(0, room - used))
            sizes.append(CGSize(width: ideal.width, height: h))
            width = max(width, ideal.width - boxSide * 2)
            height = used + max(0, h - boxGap)
        }
        return (sizes, CGSize(width: width, height: height))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        measure(subviews).total
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let m = measure(subviews)
        var y = bounds.minY, heads = 0
        for (v, size) in zip(subviews, m.sizes) {
            let tail = v[ScrollTailKey.self]
            if !tail && heads > 0 { y += boxGap }
            v.place(at: CGPoint(x: bounds.maxX + (tail ? boxSide : 0), y: y), anchor: .topTrailing, proposal: ProposedViewSize(size))
            y += size.height
            if !tail { heads += 1 }
        }
    }
}

/// 한 상자의 지금: 스크롤을 옮길지 정하는 데 보는 것만
struct BoxMark {
    let id: String
    let asking: Bool     // 답을 기다린다 (답 버튼이 있다)
    let listening: Bool  // 지금 그 물음을 말로 듣는다
    let hidden: Bool     // 접어 둔 지난 질문 (화면에 없다)
}

/// 새로 생긴 카드는 펼친 채 시작한다 (2026-12-09, 사용자). 본 적 있는 카드는 사용자가 접거나 편 그대로다.
/// seen이 없으면(적어 둔 것이 없는 첫 실행) 지금 카드는 새것으로 치지 않는다. 번호는 최근 300개만 남긴다.
func newCards(_ ids: [String], seen: [String]?) -> (fresh: [String], seen: [String]) {
    guard let seen else { return ([], ids) }
    let known = Set(seen)
    let fresh = ids.filter { !known.contains($0) }
    return (fresh, Array((seen + fresh).suffix(300)))
}

/// 새 말이나 도구 줄에는 옮기지 않는다 (읽던 자리를 지킨다). 옮기는 것은: 지금 말로 듣는 물음 → 새로 묻는 상자 → 새 상자.
func scrollTarget(old: [BoxMark], new: [BoxMark]) -> String? {
    let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let seen = new.filter { !$0.hidden }
    return seen.last { $0.listening && !(before[$0.id]?.listening ?? false) }?.id
        ?? seen.last { $0.asking && !(before[$0.id]?.asking ?? false) }?.id
        ?? seen.last { before[$0.id] == nil }?.id
}

/// 보이는 칸(shown)에 [top, bottom]이 들어오게 하는 가장 가까운 스크롤 자리. 칸보다 큰 상자는 윗부분을 보인다.
func scrollShowing(_ y: CGFloat, top: CGFloat, bottom: CGFloat, shown: CGFloat) -> CGFloat {
    min(max(y, bottom - shown), top)
}
func scrollClamped(_ y: CGFloat, content: CGFloat, shown: CGFloat) -> CGFloat { min(max(0, y), max(0, content - shown)) }

/// 스크롤의 지금: 얼마나 넘겼는지, 글 전체와 보이는 칸의 높이, 상자마다의 자리
final class ScrollSpot: ObservableObject {
    @Published var y: CGFloat = 0
    @Published var content: CGFloat = 0
    @Published var shown: CGFloat = 0
    var boxes: [String: CGRect] = [:]

    var over: Bool { shown > 0 && content - boxGap - shown > 1 } // 맨 아래의 빈 자리만 남은 것은 넘친 것이 아니다
    func scroll(by d: CGFloat) { set(y + d) }
    func set(_ v: CGFloat) { let n = scrollClamped(v, content: content, shown: shown); if n != y { y = n } }
    func show(_ id: String) {
        guard let f = boxes[id], shown > 0 else { return }
        withAnimation(.easeInOut(duration: 0.3)) { set(scrollShowing(y, top: f.minY, bottom: f.maxY, shown: shown)) }
    }
}

private struct BoxFramesKey: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) { value.merge(nextValue()) { _, b in b } }
}
extension View {
    /// 스크롤해 갈 수 있는 상자
    func scrollBox(_ id: String) -> some View {
        background(GeometryReader { g in Color.clear.preference(key: BoxFramesKey.self, value: [id: g.frame(in: .named("boxes"))]) })
    }
}

/// 글 전체를 제 높이로 놓고, 받은 높이만큼만 차지한다
private struct Viewport: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let s = subviews[0].sizeThatFits(.unspecified)
        return CGSize(width: s.width, height: min(s.height, proposal.height ?? s.height))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: .unspecified)
    }
}

/// 상자들의 스크롤. 맥의 ScrollView를 쓰지 않는다: 그 안의 버튼은 뒤에 떠 있는 창에서 첫 클릭을 못 받을 수 있다
/// (hitTest가 acceptsFirstMouse = false인 SwiftUI 속 뷰를 준다, 2026-12-08에 시험 창에서 봤다). 상자를 같은 판에 둔 채 위로 밀고 잘라 낸다.
/// 휠과 트랙패드는 Overlay가 받아 spot에 넣는다 (포커스는 가져가지 않는다). 넘어간 쪽 가장자리는 흐려지고 오른쪽에 막대가 보인다.
struct BoxScroll<C: View>: View {
    @ObservedObject var spot: ScrollSpot
    @ViewBuilder let content: () -> C

    var body: some View {
        let above = spot.y > 1
        let below = spot.over && spot.content - boxGap - spot.shown - spot.y > 1
        Viewport {
            content()
                .padding(.horizontal, boxSide).padding(.bottom, boxGap)
                .coordinateSpace(name: "boxes")
                .background(GeometryReader { g in
                    Color.clear.onAppear { spot.content = g.size.height }.onChange(of: g.size.height) { _, h in spot.content = h; spot.set(spot.y) }
                })
                .onPreferenceChange(BoxFramesKey.self) { spot.boxes = $0 }
                .offset(y: -spot.y)
        }
        .background(GeometryReader { g in
            Color.clear.onAppear { spot.shown = g.size.height; spot.set(spot.y) }.onChange(of: g.size.height) { _, h in spot.shown = h; spot.set(spot.y) }
        })
        .cardProbe("viewport")
        .clipped()
        .mask(VStack(spacing: 0) {
            LinearGradient(colors: [.black.opacity(above ? 0 : 1), .black], startPoint: .top, endPoint: .bottom).frame(height: boxGap)
            Color.black
            LinearGradient(colors: [.black, .black.opacity(below ? 0 : 1)], startPoint: .top, endPoint: .bottom).frame(height: boxGap * 2)
        })
        .overlay(alignment: .topTrailing) {
            if spot.over {
                Capsule().fill(Color.black.opacity(0.35))
                    .frame(width: 4, height: max(24, spot.shown * spot.shown / spot.content))
                    .offset(x: -3, y: spot.y / max(1, spot.content - spot.shown) * (spot.shown - max(24, spot.shown * spot.shown / spot.content)))
                    .allowsHitTesting(false)
            }
        }
        .contentShape(Rectangle())
    }
}
