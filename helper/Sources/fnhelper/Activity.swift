// New lines in the Aide box: top-left badges (speech speed · current model · computer use), action chips, and the line for the screen Aide saw.
// Chips show only what Aide actually did (src/act.ts sends them from where the work runs). Words are thought, chips are action.
// All changes are smooth: chip state (running → done·failed), screen line expand/collapse, and badge changes are all animated.
import AppKit
import SwiftUI

private let ink2 = ink
private let ladderTint = ink // The ladder (Opus · computer use) highlight is black too
let smooth = Animation.easeInOut(duration: 0.32)

private func sfName(_ icon: String) -> String { icon.hasPrefix("sf:") ? String(icon.dropFirst(3)) : "bolt.fill" }

/// Top left: speech speed · the model currently thinking · computer use (changes as it climbs the ladder)
/// One session's model badge (role box): same shape as the Aide box's model badge, with Opus in the ladder color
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

/// Current-task chip: one line that stays visible while working even if history is closed (D18, 2026-12-07, reason: action chips disappeared).
/// If something is running, that one; otherwise the last thing done.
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

/// The small down arrow that opens what was used: on Aide's card the memory, the step count and the tool lines, on a role card
/// the memories and tools of that role (in place of the "History" button). key: what it opens, in s.expanded
struct ExpandButton: View {
    @ObservedObject var s: OverlayState
    var key = "__all_actions"
    var onEdge = false // sits on a card's top border: needs its own white ground
    var body: some View {
        let open = s.expanded.contains(key)
        Button(action: {
            withAnimation(smooth) { if open { s.expanded.remove(key) } else { s.expanded.insert(key) } }
            Overlay.shared.relayout()
        }) {
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).rotationEffect(.degrees(open ? 180 : 0))
                .foregroundColor(ink2.opacity(open ? 0.85 : 0.45))
                .frame(width: 18, height: 18)
                .background(Circle().fill(ink2.opacity(0.06)))
                .background(Circle().fill(onEdge ? paper : Color.clear))
                .overlay(Circle().stroke(ink2.opacity(onEdge ? 0.12 : 0), lineWidth: 0.6))
                .contentShape(Circle())
        }.buttonStyle(.plain).help(open ? L.t("접기", "Collapse") : L.t("쓴 기억과 도구 보기", "Show memory and tools used"))
            .guideLight(key == "__all_actions" && s.light == "arrow", corner: 12)
    }
}

/// The opened list of a role card: the memories it was given or looked up, then the tools it ran. A line opens its details.
struct UsedList: View {
    @ObservedObject var s: OverlayState
    let items: [ActivityItem]
    var body: some View {
        // "brought in memory" rows come as tool lines with the brain icon (src/cc/loaded.ts)
        let memory = items.filter { $0.kind == "memory" || $0.icon == "sf:brain" }
        let tools = items.filter { $0.kind != "memory" && $0.icon != "sf:brain" }
        VStack(alignment: .leading, spacing: 4) {
            if !memory.isEmpty {
                section(L.t("쓴 기억", "Memory used"))
                ForEach(memory) { ActionChip(a: $0, s: s) }
            }
            if !tools.isEmpty {
                section(L.t("쓴 도구", "Tools used") + " · \(tools.count)")
                ForEach(tools) { ActionChip(a: $0, s: s) }
            }
        }
    }
    private func section(_ title: String) -> some View {
        Text(title).font(.system(size: 10, weight: .semibold)).foregroundColor(ink2.opacity(0.45)).padding(.top, 2)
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

/// Speech speed button (the same one on the Aide box · collapsed box · role box)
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

/// Claude Code usage button: press to expand the limits inside the box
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

/// One line per limit: name · bar · percentage used · when it refills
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

/// Box close X (same as esc: collapses into the small circle wearing a gat. Work in progress stays as is)
struct CloseButton: View {
    var body: some View {
        Button(action: { Overlay.shared.closeChat() }) {
            Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundColor(ink2.opacity(0.45))
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }.buttonStyle(.plain).help(L.t("닫기 (esc)", "Close (esc)"))
    }
}

/// One action chip line: icon · what was done · status (running/done/failed). Press to expand details (candidates, filled fields, address).
struct ActionChip: View {
    let a: ActivityItem
    @ObservedObject var s: OverlayState
    private var open: Bool { s.expanded.contains(a.id) }
    private var failed: Bool { a.state == "fail" } // Failure: inverted icon tile (black background) + bold text + octagon ✕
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

/// Action chips for this utterance. One collapsed line is the default: only the thing being done now (or done last) and the count are shown, and when the task changes, that line's text
/// changes slowly. Press to expand all, press again to collapse.
/// (2026-11-26, reason: when many tools are used, lines pop up abruptly. Keep it collapsed like Claude, so you look when you want to.)
struct ActionChips: View {
    @ObservedObject var s: OverlayState
    let items: [ActivityItem]
    var key = "__all_actions" // Key for the expanded state (separate for each role box)
    var memories: [ActivityItem] = [] // Aide's card: the memory used this turn, listed above the tools when open (not counted as steps)
    private let turn = Animation.easeInOut(duration: 0.6) // When the task changes: slow enough for the eye to follow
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

/// The screen Aide saw: the line below Aide. When a new screenshot is taken, it shows expanded for 3 seconds and collapses on its own.
/// If there are several in one utterance, flip through them left and right. Expand/collapse, enlarge.
struct ShotStrip: View {
    @ObservedObject var s: OverlayState
    let width: CGFloat
    /// " · 14:05": when the picture was taken (its file's own time)
    private func takenAt(_ path: String) -> String {
        guard let at = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date else { return "" }
        let f = DateFormatter(); f.dateFormat = "HH:mm"
        return " \u{00b7} " + f.string(from: at)
    }
    var body: some View {
        let n = s.shots.count
        let i = min(max(s.shotIndex, 0), max(n - 1, 0))
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Button(action: { Overlay.shared.toggleShots() }) {
                    HStack(spacing: 5) {
                        Image(systemName: "eye").font(.system(size: 9.5, weight: .bold))
                        Text(L.t("에이드가 본 화면", "What Aide saw") + (s.shotKeep && n > 0 ? takenAt(s.shots[i]) : "")).font(.system(size: 10.5, weight: .semibold))
                        if n > 1 { Text("\(i + 1)/\(n)").font(.system(size: 10, weight: .semibold).monospacedDigit()).contentTransition(.numericText()) }
                        Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
                            .rotationEffect(.degrees(s.shotOpen ? 180 : 0))
                    }
                    .foregroundColor(ink2.opacity(0.5))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).help(s.shotOpen ? L.t("접기", "Collapse") : L.t("펼치기", "Expand"))
                // Small preview while collapsed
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
                    // Don't collapse while the pointer is over it (being viewed)
                    .onHover { Overlay.shared.holdShots($0) }
            }
        }
        .animation(smooth, value: s.shotOpen)
        .animation(smooth, value: s.shotIndex)
        .animation(smooth, value: n)
    }
}

/// Enlarged view: one window scaled up to 80% of the screen size (when closed, it is kept and reused next time)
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

/// Aide's black cursor on the screen (when clicking outside a web page: desktop_click). Same shape as the cursor inside a web page.
/// It glides from its last position to the spot to click, shows one pressing motion, and disappears shortly after. It does not receive mouse input.
final class ScreenPointer {
    static let shared = ScreenPointer()
    private var panel: NSPanel?
    private var hideWork: DispatchWorkItem?
    private let size: CGFloat = 44  // Larger than the dot (22) so the shadow isn't cut off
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
    /// x, y: coordinates on the whole screen (top left is 0, same basis as CGEvent)
    func press(x: CGFloat, y: CGFloat) {
        let p = panel ?? make()
        let h = NSScreen.screens.first?.frame.height ?? 0
        let target = NSPoint(x: x - size / 2, y: h - y - size / 2)
        hideWork?.cancel()
        if !p.isVisible {
            // On first appearance: starts from the upper right, near the spot to click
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
            // Pressing motion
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


/// Shortcut (2026-12-04): words sent directly by code without the model judging. The user knows it passed through without judgment, and if it's wrong, undoes it right away.
struct ShortcutMark: Equatable { var route: String; var label: String; var at: Double }

/// 2026-12-06, reason: instead of a long notice line and a bent arrow, a single mark saying it's a shortcut is enough
/// ("let's apply" → "Call Applier"). So one lightning bolt + one chip with a few words on what was done. Undo is the ✕ that appears when you hover over the chip
/// (saying "that's not it" also still works).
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


/// Continuing (2026-12-04): the user can't see Aide's earlier words again. It shows what a short reply is being taken as a reply to, and ✕ starts fresh.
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
