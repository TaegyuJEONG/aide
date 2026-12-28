import SwiftUI

// When the boxes overflow the bottom of the screen (2026-12-08, reason: scroll when there are many boxes).
// My box and the Aide box (question · answer buttons · report list) stay in place, and only what is below them (role boxes · notes · pick list) scrolls.
// The threshold is not a count but the height left on screen: if everything fits, there is nothing to scroll and it looks the same as before.

/// Empty space around a box (where the shadow · top-edge tab · top-right button stick out). Scrolling clips whatever is outside, so this much is kept inside the scroll.
let boxSide: CGFloat = 14, boxGap: CGFloat = 18
let foldedGap: CGFloat = 6 // Gap between role cards collapsed to one line

/// Marker for the scrolling tail slot
private struct ScrollTailKey: LayoutValueKey { static let defaultValue = false }
extension View {
    func scrollTail() -> some View { layoutValue(key: ScrollTailKey.self, value: true) }
}

/// Stacks from the top, aligned to the right, and gives the tail slot (scroll) only the remaining height.
/// The content of the tail slot (BoxScroll) has its own empty space of boxGap above and below · boxSide left and right: the top gap is the spacing from the box above,
/// and the bottom and side space is laid over the outer margin (so the window size is the same as without scrolling).
struct PinnedStack: Layout {
    /// The height available for this group and the margin below it (boxGap)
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

/// A box's current state: only what is looked at to decide whether to move the scroll
struct BoxMark {
    let id: String
    let asking: Bool     // Waiting for an answer (has answer buttons)
    let listening: Bool  // Now listening to that question by voice
    let hidden: Bool     // A past question that was folded away (not on screen)
}

/// A newly created card starts expanded (2026-12-09, user). A card seen before stays as the user collapsed or expanded it.
/// If there is no seen (first run with nothing recorded), current cards are not counted as new. Only the latest 300 ids are kept.
func newCards(_ ids: [String], seen: [String]?) -> (fresh: [String], seen: [String]) {
    guard let seen else { return ([], ids) }
    let known = Set(seen)
    let fresh = ids.filter { !known.contains($0) }
    return (fresh, Array((seen + fresh).suffix(300)))
}

/// Does not move on new speech or tool lines (keeps the reading position). What moves it: the question now being listened to by voice → a box newly asking → a new box.
func scrollTarget(old: [BoxMark], new: [BoxMark]) -> String? {
    let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let seen = new.filter { !$0.hidden }
    return seen.last { $0.listening && !(before[$0.id]?.listening ?? false) }?.id
        ?? seen.last { $0.asking && !(before[$0.id]?.asking ?? false) }?.id
        ?? seen.last { before[$0.id] == nil }?.id
}

/// The nearest scroll position that brings [top, bottom] into the visible area (shown). A box larger than the area shows its upper part.
func scrollShowing(_ y: CGFloat, top: CGFloat, bottom: CGFloat, shown: CGFloat) -> CGFloat {
    min(max(y, bottom - shown), top)
}
func scrollClamped(_ y: CGFloat, content: CGFloat, shown: CGFloat) -> CGFloat { min(max(0, y), max(0, content - shown)) }

/// The scroll's current state: how far it has scrolled, the heights of the whole content and the visible area, and each box's position
final class ScrollSpot: ObservableObject {
    @Published var y: CGFloat = 0
    @Published var content: CGFloat = 0
    @Published var shown: CGFloat = 0
    var boxes: [String: CGRect] = [:]

    var over: Bool { shown > 0 && content - boxGap - shown > 1 } // If only the empty space at the very bottom is left over, it does not count as overflow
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
    /// A box that can be scrolled
    func scrollBox(_ id: String) -> some View {
        background(GeometryReader { g in Color.clear.preference(key: BoxFramesKey.self, value: [id: g.frame(in: .named("boxes"))]) })
    }
}

/// Lays out the whole text at its own height, and takes up only as much height as it is given
private struct Viewport: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let s = subviews[0].sizeThatFits(.unspecified)
        return CGSize(width: s.width, height: min(s.height, proposal.height ?? s.height))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: .unspecified)
    }
}

/// Scrolling for the boxes. The Mac's ScrollView is not used: buttons inside it may not get the first click in a window floating behind
/// (hitTest returns a view inside SwiftUI with acceptsFirstMouse = false, seen in a test window on 2026-12-08). The box stays on the same panel, is pushed upward and clipped.
/// Wheel and trackpad input is received by Overlay and put into spot (it does not take focus). The edge that content has passed beyond fades out, and a bar shows on the right.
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
