// 에이드 상자의 새 줄들: 왼쪽 위 배지(말 속도 · 지금 모델 · 컴퓨터 유즈), 행동 칩, 에이드가 본 화면 줄.
// 칩은 에이드가 실제로 한 일만 보인다 (src/act.ts가 일이 도는 자리에서 보낸다). 말은 생각, 칩은 행동.
// 모든 변화는 부드럽게: 칩 상태(도는 중 → 끝남·실패), 화면 줄 펼침·접힘, 배지 바뀜 모두 애니메이션으로.
import AppKit
import SwiftUI

private let ink2 = ink
private let ladderTint = ink // 사다리(Opus · 컴퓨터 유즈) 강조도 검정
let smooth = Animation.easeInOut(duration: 0.32)

private func sfName(_ icon: String) -> String { icon.hasPrefix("sf:") ? String(icon.dropFirst(3)) : "bolt.fill" }

/// 왼쪽 위: 말 속도 · 지금 생각하는 모델 · 컴퓨터 유즈 (사다리를 오르면 바뀐다)
/// 한 세션의 모델 배지 (역할 상자): Aide 상자의 모델 배지와 같은 모양, Opus는 사다리 색
struct ModelBadge: View {
    let model: String
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "cpu").font(.system(size: 8.5, weight: .bold))
            Text(model).font(.system(size: 10, weight: .semibold)).lineLimit(1)
        }
        .foregroundColor(model == "Opus" ? ladderTint : ink2.opacity(0.55))
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(Capsule().fill((model == "Opus" ? ladderTint : ink2).opacity(model == "Opus" ? 0.13 : 0.06)))
        .fixedSize()
        .help(L.t("이 역할이 생각하는 모델", "This role's model"))
    }
}

/// 지금 하는 일 칩: 히스토리를 닫아도 일하는 동안에는 늘 보이는 한 줄 (D18, 2026-12-07, 이유: 액션 칩이 사라짐).
/// 도는 것이 있으면 그것, 없으면 마지막에 한 일.
struct NowChip: View {
    let items: [ActivityItem]
    @ObservedObject var s: OverlayState
    var body: some View {
        if let a = items.last(where: { $0.state == "run" }) ?? items.last {
            ActionChip(a: a, s: s)
                .id(a.id).transition(.opacity)
                .padding(.horizontal, 8).padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink2.opacity(0.035)))
        }
    }
}

/// First run: why Aide does this, one small line under the line that says what it does now
struct WhyLine: View {
    let text: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text("Why").font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink2.opacity(0.42)).fixedSize()
            Text(text).font(.system(size: 11.5, weight: .medium)).foregroundColor(ink2.opacity(0.72))
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
    }
}

/// 히스토리 (2026-12-07, 이유: 도구 줄은 개발자나 보고 비개발자에게는 필요 없다. 상자를 많이 열어도 덜 붐비게).
/// 지난 도구 줄은 기본으로 숨기고(지금 하는 일은 NowChip) 모델 이름 오른쪽의 이 단추를 눌러야 보인다. 설정 "히스토리 항상 보여주기"(showHistory)면 단추 없이 늘 보인다.
/// Role cards only (Aide's card has a small down arrow instead). key: the role card's id
struct HistoryButton: View {
    @ObservedObject var s: OverlayState
    let key: String
    var body: some View {
        let open = s.historyOpen.contains(key)
        Button(action: {
            withAnimation(smooth) {
                if open { s.historyOpen.remove(key) } else {
                    // 지금 하는 일 한 줄은 이미 보이니, 열면 지난 단계까지 바로 펼친다
                    s.historyOpen.insert(key); s.expanded.insert("role-steps-\(key)")
                }
            }
            Overlay.shared.relayout()
        }) {
            HStack(spacing: 3) {
                Text(L.t("히스토리", "History")).font(.system(size: 9.5, weight: .semibold))
                Image(systemName: "chevron.down").font(.system(size: 7, weight: .bold)).rotationEffect(.degrees(open ? 180 : 0))
            }
            .foregroundColor(ink2.opacity(open ? 0.85 : 0.5))
            .padding(.horizontal, 6).frame(height: 16)
            .background(Capsule().fill(paper))
            .overlay(Capsule().stroke(ink2.opacity(open ? 0.3 : 0.12), lineWidth: 0.6))
            .contentShape(Capsule())
            .fixedSize()
        }.buttonStyle(.plain).help(open ? L.t("히스토리 접기", "Hide history") : L.t("에이드가 한 일 보기", "Show what was done"))
    }
}

/// Aide's card: the small arrow that opens the memory used, the step count and the tool lines, where the History button was
struct ExpandButton: View {
    @ObservedObject var s: OverlayState
    var body: some View {
        let open = s.expanded.contains("__all_actions")
        Button(action: {
            withAnimation(smooth) { if open { s.expanded.remove("__all_actions") } else { s.expanded.insert("__all_actions") } }
            Overlay.shared.relayout()
        }) {
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).rotationEffect(.degrees(open ? 180 : 0))
                .foregroundColor(ink2.opacity(open ? 0.85 : 0.45))
                .frame(width: 18, height: 18)
                .background(Circle().fill(ink2.opacity(0.06)))
                .contentShape(Circle())
        }.buttonStyle(.plain).help(open ? L.t("접기", "Collapse") : L.t("도구, 기억, 단계 보기", "Show tools, memory and steps"))
            .guideLight(s.light == "arrow", corner: 12)
    }
}

/// First run guide: a ring around the one part of Aide's card that the line on screen is about
extension View {
    func guideLight(_ on: Bool, corner: CGFloat = 8) -> some View {
        overlay(RoundedRectangle(cornerRadius: corner, style: .continuous).stroke(ink2, lineWidth: 2).padding(-3)
            .shadow(color: ink2.opacity(0.35), radius: 6).opacity(on ? 1 : 0).allowsHitTesting(false))
    }
}

struct EngineBadges: View {
    @ObservedObject var s: OverlayState
    var expand = false // there is work or memory to open
    var body: some View {
        HStack(spacing: 5) {
            SpeedButton(s: s)
            UsageButton(s: s)
            if !s.engineModel.isEmpty {
                HStack(spacing: 3) {
                    Image(systemName: "cpu").font(.system(size: 8.5, weight: .bold))
                    Text(s.engineModel).font(.system(size: 10, weight: .semibold))
                }
                .foregroundColor(s.engineModel == "Opus" ? ladderTint : ink2.opacity(0.55))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Capsule().fill((s.engineModel == "Opus" ? ladderTint : ink2).opacity(s.engineModel == "Opus" ? 0.13 : 0.06)))
                .id("model-\(s.engineModel)")
                .transition(.asymmetric(insertion: .scale(scale: 0.8, anchor: .leading).combined(with: .opacity), removal: .opacity))
                .help(L.t("지금 생각하는 모델", "Model thinking now"))
            }
            if expand { ExpandButton(s: s).transition(.opacity) }
            if s.engineCU {
                HStack(spacing: 3) {
                    Image(systemName: "cursorarrow.rays").font(.system(size: 8.5, weight: .bold))
                    Text(L.t("컴퓨터 유즈", "Computer use")).font(.system(size: 10, weight: .semibold))
                }
                .foregroundColor(ladderTint)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Capsule().fill(ladderTint.opacity(0.13)))
                .transition(.scale(scale: 0.8, anchor: .leading).combined(with: .opacity))
            }
            Spacer(minLength: 0)
        }
        .animation(smooth, value: s.engineModel)
        .animation(smooth, value: s.engineCU)
        .animation(smooth, value: s.speed)
    }
}

/// 말 속도 버튼 (에이드 상자 · 접힌 상자 · 역할 상자 모두에 같은 것)
struct SpeedButton: View {
    @ObservedObject var s: OverlayState
    var body: some View {
        Button(action: { Overlay.shared.cycleSpeed() }) {
            Text(String(format: "%g×", s.speed)).font(.system(size: 10, weight: .semibold).monospacedDigit())
                .foregroundColor(ink2.opacity(0.55))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Capsule().fill(ink2.opacity(0.06)))
                .contentTransition(.numericText())
        }.buttonStyle(.plain).help(L.t("말 속도 (누르면 바뀜)", "Speech speed (click to change)"))
        .animation(smooth, value: s.speed)
    }
}

/// Claude Code 사용량 단추: 누르면 상자 안에 한도가 펴진다
struct UsageButton: View {
    @ObservedObject var s: OverlayState
    var body: some View {
        Button(action: { Overlay.shared.toggleUsage() }) {
            HStack(spacing: 3) {
                Image(systemName: "gauge.with.dots.needle.50percent").font(.system(size: 9, weight: .bold))
                Text(L.t("사용량", "Usage")).font(.system(size: 10, weight: .semibold))
            }
            .foregroundColor(ink2.opacity(s.usageOpen ? 0.9 : 0.55))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Capsule().fill(ink2.opacity(s.usageOpen ? 0.13 : 0.06)))
            .contentShape(Capsule())
        }.buttonStyle(.plain).help(L.t("Claude Code 한도를 얼마나 썼는지", "How much of the Claude Code limits is used"))
    }
}

/// 한도마다 한 줄: 이름 · 막대 · 쓴 비율 · 다시 차는 때
struct UsagePanel: View {
    @ObservedObject var s: OverlayState
    private func name(_ r: UsageRow) -> String {
        guard let m = r.model else { return L.t("5시간", "5 hours") }
        return m == "all models" ? L.t("주간 전체", "Week") : L.t("주간 \(m)", "Week \(m)")
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(s.usage ?? []) { r in
                HStack(spacing: 6) {
                    Text(name(r)).font(.system(size: 11, weight: .semibold)).frame(width: 74, alignment: .leading).lineLimit(1)
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(ink2.opacity(0.09))
                            Capsule().fill(ink2.opacity(r.percent >= 80 ? 0.95 : 0.5)).frame(width: g.size.width * CGFloat(min(100, r.percent)) / 100)
                        }
                    }.frame(height: 5)
                    Text("\(r.percent)%").font(.system(size: 11, weight: .bold).monospacedDigit()).frame(width: 34, alignment: .trailing)
                    Text(r.resets.isEmpty ? "" : L.t("\(ClaudeUsage.koreanTime(r.resets)) 초기화", "resets \(r.resets)"))
                        .font(.system(size: 10)).foregroundColor(ink2.opacity(0.5)).frame(width: 82, alignment: .trailing).lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            if s.usageLoading {
                Text(L.t("Claude Code에서 읽는 중…", "Reading from Claude Code…")).font(.system(size: 10.5)).foregroundColor(ink2.opacity(0.5))
            } else if s.usage == nil {
                Text(L.t("사용량을 못 읽었어요", "Couldn't read the usage")).font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink2.opacity(0.7))
            }
        }
        .foregroundColor(ink2.opacity(0.85))
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink2.opacity(0.04)))
    }
}

/// 상자 닫기 X (esc와 같다: 모자 쓴 작은 원으로 접는다. 하던 일은 그대로)
struct CloseButton: View {
    var body: some View {
        Button(action: { Overlay.shared.closeChat() }) {
            Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundColor(ink2.opacity(0.45))
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }.buttonStyle(.plain).help(L.t("닫기 (esc)", "Close (esc)"))
    }
}

/// 행동 칩 한 줄: 아이콘 · 한 일 · 상태(도는 중/끝남/실패). 누르면 자세한 것(후보, 채운 칸, 주소)이 펼쳐진다.
struct ActionChip: View {
    let a: ActivityItem
    @ObservedObject var s: OverlayState
    private var open: Bool { s.expanded.contains(a.id) }
    private var failed: Bool { a.state == "fail" } // 실패: 뒤집힌 아이콘 타일(검정 바탕) + 굵은 글 + 팔각 ✕
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Button(action: {
                if s.expanded.contains(a.id) { s.expanded.remove(a.id) } else { s.expanded.insert(a.id) }
                Overlay.shared.relayout()
            }) {
                HStack(spacing: 7) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 5, style: .continuous).fill(ink2.opacity(failed ? 1 : a.kind == "ladder" ? 0.16 : 0.07)).frame(width: 19, height: 19)
                        Image(systemName: sfName(a.icon)).font(.system(size: 9, weight: .bold)).foregroundColor(failed ? .white : ink2.opacity(0.8))
                    }
                    Text(a.title).font(.system(size: 11.5, weight: failed ? .bold : a.kind == "ladder" ? .semibold : .medium))
                        .foregroundColor(ink2.opacity(failed ? 1 : a.state == "run" ? 0.9 : 0.72))
                        .lineLimit(1).truncationMode(.middle)
                        .contentTransition(.opacity)
                    if a.count > 1 { Text("×\(a.count)").font(.system(size: 10, weight: .semibold)).foregroundColor(ink2.opacity(0.4)) }
                    Spacer(minLength: 0)
                    ZStack {
                        if a.state == "run" {
                            ProgressView().controlSize(.mini).scaleEffect(0.6).tint(ink2).transition(.opacity)
                        } else if a.state == "fail" {
                            Image(systemName: "xmark.octagon.fill").font(.system(size: 11.5)).foregroundColor(ink2).transition(.scale.combined(with: .opacity))
                        } else {
                            Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundColor(ink2.opacity(0.45))
                                .transition(.scale.combined(with: .opacity))
                        }
                    }.frame(width: 14)
                    if !a.details.isEmpty {
                        Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundColor(ink2.opacity(0.3))
                            .rotationEffect(.degrees(open ? 180 : 0))
                    }
                }
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if open && !a.details.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(a.details.prefix(14).enumerated()), id: \.offset) { _, d in
                        Text(d).font(.system(size: 10.5)).foregroundColor(ink2.opacity(0.6))
                            .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                    }
                    if a.details.count > 14 { Text("+\(a.details.count - 14)").font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink2.opacity(0.4)) }
                }
                .padding(.leading, 26)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .animation(smooth, value: a.state)
        .animation(smooth, value: a.title)
        .animation(smooth, value: open)
    }
}

/// 이번 말의 행동 칩들. 접힌 한 줄이 기본이다: 지금(또는 마지막에) 한 일 하나와 개수만 보이고, 일이 바뀌면 그 줄의 글이
/// 천천히 바뀐다. 누르면 전체가 펼쳐지고, 한 번 더 누르면 접힌다.
/// (2026-11-26, 이유: 도구를 많이 쓰면 줄이 툭툭 올라온다. Claude처럼 접어 두고, 보고 싶을 때 보게.)
struct ActionChips: View {
    @ObservedObject var s: OverlayState
    let items: [ActivityItem]
    var key = "__all_actions" // 펼침 상태의 열쇠 (역할 상자마다 따로)
    var memories: [ActivityItem] = [] // Aide's card: the memory used this turn, listed above the tools when open (not counted as steps)
    private let turn = Animation.easeInOut(duration: 0.6) // 한 일이 바뀔 때: 눈이 따라올 만큼 천천히
    var body: some View {
        let open = s.expanded.contains(key)
        let last = items.last ?? memories.last
        let running = items.contains { $0.state == "run" }
        let failed = last?.state == "fail"
        VStack(alignment: .leading, spacing: 4) {
            if let last {
                Button(action: {
                    if open { s.expanded.remove(key) } else { s.expanded.insert(key) }
                    Overlay.shared.relayout()
                }) {
                    HStack(spacing: 7) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 5, style: .continuous).fill(ink2.opacity(failed && !open ? 1 : 0.07)).frame(width: 19, height: 19)
                            Image(systemName: open ? "list.bullet" : sfName(last.icon)).font(.system(size: 9, weight: .bold)).foregroundColor(failed && !open ? .white : ink2.opacity(0.8))
                                .id(open ? "all" : "icon-\(last.id)").transition(.opacity)
                        }
                        Text(!open ? last.title : items.isEmpty ? L.t("쓴 기억", "Memory used") : L.t("한 일 \(items.count)개", items.count == 1 ? "1 step" : "\(items.count) steps"))
                            .font(.system(size: 11.5, weight: failed && !open ? .bold : .medium))
                            .foregroundColor(ink2.opacity(failed && !open ? 1 : running ? 0.9 : 0.72))
                            .lineLimit(1).truncationMode(.middle)
                            .id(open ? "all" : "title-\(last.id)-\(last.title)").transition(.opacity)
                        Spacer(minLength: 0)
                        if !open && items.count > 1 {
                            Text("\(items.count)").font(.system(size: 10, weight: .semibold).monospacedDigit()).foregroundColor(ink2.opacity(0.45))
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Capsule().fill(ink2.opacity(0.06)))
                                .contentTransition(.numericText())
                        }
                        ZStack {
                            if running { ProgressView().controlSize(.mini).scaleEffect(0.6).tint(ink2).transition(.opacity) }
                            else if failed { Image(systemName: "xmark.octagon.fill").font(.system(size: 11.5)).foregroundColor(ink2).transition(.opacity) }
                            else { Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundColor(ink2.opacity(0.45)).transition(.opacity) }
                        }.frame(width: 14)
                        Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundColor(ink2.opacity(0.35))
                            .rotationEffect(.degrees(open ? 180 : 0))
                    }
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).help(open ? L.t("접기", "Collapse") : L.t("한 일 모두 보기", "Show every step"))
            }
            if open {
                if !memories.isEmpty {
                    if !items.isEmpty { section(L.t("쓴 기억", "Memory used")) }
                    ForEach(memories) { a in
                        ActivityRow(a: a, s: s).transition(.opacity)
                    }
                    if !items.isEmpty { section(L.t("쓴 도구", "Tools used")) }
                }
                ForEach(items) { a in
                    ActionChip(a: a, s: s).transition(.opacity)
                }
            }
        }
        .animation(turn, value: last?.id)
        .animation(turn, value: last?.title)
        .animation(smooth, value: running)
        .animation(smooth, value: open)
        .animation(smooth, value: items.count)
    }
    private func section(_ title: String) -> some View {
        Text(title).font(.system(size: 10, weight: .semibold)).foregroundColor(ink2.opacity(0.45)).padding(.top, 2)
    }
}

/// 에이드가 본 화면: 에이드 아래 줄. 새 화면을 찍으면 3초 펼쳐 보이고 스스로 접힌다.
/// 한 말에 여러 장이면 좌우로 넘긴다. 펼치기·접기, 크게 보기.
struct ShotStrip: View {
    @ObservedObject var s: OverlayState
    let width: CGFloat
    var body: some View {
        let n = s.shots.count
        let i = min(max(s.shotIndex, 0), max(n - 1, 0))
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Button(action: { Overlay.shared.toggleShots() }) {
                    HStack(spacing: 5) {
                        Image(systemName: "eye").font(.system(size: 9.5, weight: .bold))
                        Text(L.t("에이드가 본 화면", "What Aide saw")).font(.system(size: 10.5, weight: .semibold))
                        if n > 1 { Text("\(i + 1)/\(n)").font(.system(size: 10, weight: .semibold).monospacedDigit()).contentTransition(.numericText()) }
                        Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
                            .rotationEffect(.degrees(s.shotOpen ? 180 : 0))
                    }
                    .foregroundColor(ink2.opacity(0.5))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).help(s.shotOpen ? L.t("접기", "Collapse") : L.t("펼치기", "Expand"))
                // 접혀 있을 때는 작은 미리 보기
                if !s.shotOpen, n > 0, let img = s.shotImages[s.shots[i]] {
                    Image(nsImage: img).resizable().aspectRatio(contentMode: .fill)
                        .frame(width: 34, height: 20).clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 3, style: .continuous).stroke(ink2.opacity(0.14), lineWidth: 0.5))
                        .transition(.opacity)
                        .onTapGesture { Overlay.shared.toggleShots() }
                }
                Spacer(minLength: 0)
                if n > 1 {
                    Button(action: { Overlay.shared.stepShot(-1) }) { Image(systemName: "chevron.left").font(.system(size: 9.5, weight: .bold)) }
                        .buttonStyle(.plain).foregroundColor(ink2.opacity(i > 0 ? 0.55 : 0.18)).disabled(i == 0).help(L.t("이전 화면", "Previous"))
                    Button(action: { Overlay.shared.stepShot(1) }) { Image(systemName: "chevron.right").font(.system(size: 9.5, weight: .bold)) }
                        .buttonStyle(.plain).foregroundColor(ink2.opacity(i < n - 1 ? 0.55 : 0.18)).disabled(i >= n - 1).help(L.t("다음 화면", "Next"))
                }
                if n > 0 {
                    Button(action: { Overlay.shared.showLarge(s.shots[i]) }) { Image(systemName: "arrow.up.left.and.arrow.down.right").font(.system(size: 9.5, weight: .bold)) }
                        .buttonStyle(.plain).foregroundColor(ink2.opacity(0.5)).help(L.t("크게 보기", "View large"))
                }
            }
            if s.shotOpen, n > 0, let img = s.shotImages[s.shots[i]] {
                Image(nsImage: img).resizable().aspectRatio(contentMode: .fit)
                    .frame(width: width)
                    .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(ink2.opacity(0.16), lineWidth: 0.6))
                    .id(s.shots[i])
                    .transition(.opacity)
                    .onTapGesture { Overlay.shared.showLarge(s.shots[i]) }
                    // 손이 올라가 있으면 접지 않는다 (보는 중)
                    .onHover { Overlay.shared.holdShots($0) }
            }
        }
        .animation(smooth, value: s.shotOpen)
        .animation(smooth, value: s.shotIndex)
        .animation(smooth, value: n)
    }
}

/// 크게 보기: 화면 크기의 80%까지 키운 창 하나 (닫으면 그대로 남겨 다음에 다시 쓴다)
final class LargeShot {
    static var win: NSWindow?
    static func show(_ path: String) {
        guard let img = NSImage(contentsOfFile: path), let scr = NSScreen.main else { return }
        let v = scr.visibleFrame
        let r = min(v.width * 0.8 / max(img.size.width, 1), v.height * 0.8 / max(img.size.height, 1), 1)
        let size = NSSize(width: img.size.width * r, height: img.size.height * r)
        let w = win ?? NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        win = w
        w.title = L.t("에이드가 본 화면", "What Aide saw")
        w.isReleasedWhenClosed = false
        w.level = .floating
        let iv = NSImageView(image: img)
        iv.imageScaling = .scaleProportionallyUpOrDown
        w.contentView = iv
        w.setContentSize(size)
        w.center()
        w.alphaValue = 0
        NSApp.activate(ignoringOtherApps: true)
        w.makeKeyAndOrderFront(nil)
        NSAnimationContext.runAnimationGroup { c in c.duration = 0.22; w.animator().alphaValue = 1 }
    }
}

/// 화면 위의 에이드 검은 커서 (웹페이지 밖을 누를 때: desktop_click). 웹페이지 안의 커서와 같은 모양.
/// 마지막 자리에서 누를 자리로 미끄러져 가서 한 번 눌리는 모양을 보이고, 잠시 뒤 사라진다. 마우스 입력은 받지 않는다.
final class ScreenPointer {
    static let shared = ScreenPointer()
    private var panel: NSPanel?
    private var hideWork: DispatchWorkItem?
    private let size: CGFloat = 44  // 그림자가 잘리지 않게 점(22)보다 넉넉히
    private func make() -> NSPanel {
        let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: size, height: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
        p.level = .screenSaver; p.ignoresMouseEvents = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let v = NSView(frame: NSRect(x: 0, y: 0, width: size, height: size))
        v.wantsLayer = true
        let dot = CALayer()
        dot.frame = CGRect(x: (size - 22) / 2, y: (size - 22) / 2, width: 22, height: 22)
        dot.cornerRadius = 11
        dot.backgroundColor = NSColor(white: 0.08, alpha: 0.88).cgColor
        dot.borderColor = NSColor(white: 1, alpha: 0.9).cgColor
        dot.borderWidth = 3
        dot.shadowColor = NSColor.black.cgColor; dot.shadowOpacity = 0.35; dot.shadowRadius = 6; dot.shadowOffset = CGSize(width: 0, height: -3)
        dot.name = "dot"
        v.layer?.addSublayer(dot)
        p.contentView = v
        panel = p
        return p
    }
    /// x, y: 화면 전체 좌표 (왼쪽 위가 0, CGEvent와 같은 기준)
    func press(x: CGFloat, y: CGFloat) {
        let p = panel ?? make()
        let h = NSScreen.screens.first?.frame.height ?? 0
        let target = NSPoint(x: x - size / 2, y: h - y - size / 2)
        hideWork?.cancel()
        if !p.isVisible {
            // 처음 나타날 때: 누를 자리 근처 오른쪽 위에서 시작한다
            p.setFrameOrigin(NSPoint(x: target.x + 60, y: target.y + 40))
            p.alphaValue = 0
            p.orderFrontRegardless()
        }
        NSAnimationContext.runAnimationGroup({ c in
            c.duration = 0.45
            c.timingFunction = CAMediaTimingFunction(controlPoints: 0.3, 0.7, 0.2, 1)
            p.animator().setFrame(NSRect(origin: target, size: NSSize(width: self.size, height: self.size)), display: true)
            p.animator().alphaValue = 1
        }, completionHandler: {
            // 누르는 모양
            if let dot = p.contentView?.layer?.sublayers?.first(where: { $0.name == "dot" }) {
                let a = CABasicAnimation(keyPath: "transform.scale")
                a.fromValue = 1; a.toValue = 0.7; a.duration = 0.12; a.autoreverses = true
                dot.add(a, forKey: "press")
            }
        })
        let w = DispatchWorkItem { [weak self] in
            guard let p = self?.panel else { return }
            NSAnimationContext.runAnimationGroup({ c in c.duration = 0.3; p.animator().alphaValue = 0 }, completionHandler: { p.orderOut(nil) })
        }
        hideWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: w)
    }
}


/// 바로가기 (2026-12-04): 모델이 판단하지 않고 코드가 바로 보낸 말. 사용자가 판단 없이 넘어감를 알고, 아니면 바로 되돌린다.
struct ShortcutMark: Equatable { var route: String; var label: String; var at: Double }

/// 2026-12-06, 이유: 긴 안내 줄과 꺾인 화살표 대신 바로가기임을 알리는 표시 하나면 된다
/// ("지원하자" → "Applier 부르기"). 그래서 번개 하나 + 무엇을 했는지 한 마디의 칩 하나. 되돌리기는 칩에 올리면 나오는 ✕
/// (말로 "이건 아니야"도 그대로 된다).
struct ShortcutRow: View {
    let mark: ShortcutMark
    @State private var hover = false
    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: "bolt.fill").font(.system(size: 9, weight: .bold))
                Text(mark.label).font(.system(size: 11, weight: .semibold)).lineLimit(1).truncationMode(.tail)
                if hover {
                    Button(action: { Overlay.shared.requestUndoShortcut() }) {
                        Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundColor(ink2.opacity(0.6))
                            .frame(width: 14, height: 14).background(Circle().fill(ink2.opacity(0.08))).contentShape(Circle())
                    }.buttonStyle(.plain).help(L.t("이건 아니야: 에이드가 다시 생각해요", "Not this: Aide thinks again")).transition(.opacity)
                }
            }
            .foregroundColor(ink2.opacity(0.8))
            .padding(.leading, 8).padding(.trailing, hover ? 4 : 8).frame(height: 21)
            .background(Capsule().fill(ink2.opacity(0.06)))
            .contentShape(Capsule())
            .onHover { h in withAnimation(.easeOut(duration: 0.15)) { hover = h } }
            .help(L.t("바로 한 일이에요 (모델이 고르지 않음). 아니면 ✕ 또는 \"이건 아니야\"", "Done straight away (no model). Not it? ✕ or say \"not this\""))
            Spacer(minLength: 0)
        }
    }
}


/// 이어서 (2026-12-04): 사용자는 에이드의 지난 말을 다시 볼 수 없다. 짧은 대답이 무엇에 대한 대답으로 받아지는지 보이고, ✕로 새로 시작한다.
struct ContinueMark: Equatable { var text: String; var at: Double }

struct ContinueRow: View {
    let mark: ContinueMark
    private var ago: String {
        let m = Int(max(0, Date().timeIntervalSince1970 * 1000 - mark.at) / 60_000)
        return m < 1 ? L.t("방금", "just now") : L.t("\(m)분 전", "\(m) min ago")
    }
    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 4) {
                Image(systemName: "arrow.turn.down.right").font(.system(size: 9, weight: .bold))
                Text(L.t("이어서", "Continuing")).font(.system(size: 10.5, weight: .bold))
                Text("\u{201C}\(mark.text)\u{201D}").font(.system(size: 11)).lineLimit(1).truncationMode(.middle)
                Text("· \(ago)").font(.system(size: 10)).foregroundColor(ink2.opacity(0.45))
            }
            .foregroundColor(ink2.opacity(0.7))
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(ink2.opacity(0.06)))
            .help(L.t("이 말을 에이드의 이 물음에 대한 대답으로 받아요", "Your words will be taken as the answer to this"))
            Button(action: { Overlay.shared.requestContinueOff() }) {
                Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)).foregroundColor(ink2.opacity(0.5))
                    .frame(width: 18, height: 18).background(Circle().fill(ink2.opacity(0.06))).contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help(L.t("이어 받지 않고 새로 시작", "Start fresh instead"))
            Spacer(minLength: 0)
        }
    }
}
