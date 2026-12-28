// 오른쪽 위에 뜨는 작은 창: 일렁이는 동그라미 + 자막(받아쓴 말, 동료의 대답).
// 상태: listening(듣는 중, 목소리 크기에 반응) / thinking(받아쓰기·생각 중) / working·tool(일하는 중) / speaking(대답 중) / idle(숨김)
// 동료(node)는 상태를 JSON 파일에 쓰고, 헬퍼가 0.1초마다 읽어 반영한다.
//   {mode, heard, tool, reply, pack?, role?, list?: {title?, items: [String], selected?}, receipt?, steps?: [{text, state}],
//    rec?: {started(ms), count, steps: [{text, icon}]}}   rec: 스킬 녹화 중. 있는 동안 상자는 작은 기록 줄로 계속 남는다
//   - heard/reply/tool: 없으면 이전 값을 그대로 둔다 (예전 그대로)
//   - pack/role/list/receipt: 없거나 null이거나 ""이면 숨긴다
//   - list.selected: items의 0부터 세는 번호 (items[0]이 화면에 "1"로 보인다). 범위 밖이면 무시
//   - list.items: 최대 10개까지 보여준다
import AppKit
import SwiftUI

// 화면 글자 언어: VS_LOCALE이 en으로 시작하면 영어, 없으면 영어, 그 밖에는 한국어
enum L {
    static let en = (ProcessInfo.processInfo.environment["VS_LOCALE"] ?? "en-US").lowercased().hasPrefix("en")
    static func t(_ ko: String, _ en: String) -> String { L.en ? en : ko }
}

// 뒤에서 도는 작업 한 단계 (예: 배포). state: run · done · fail
/// 활동 상자 한 줄: 쓴 도구나 기억. 같은 것은 묶여 count가 늘고, 펼치면 details(주소·경로·미리 보기)가 보인다.
/// 역할 상자 하나: 일하는 역할(서브에이전트) 하나. 같은 역할이 두 일을 맡으면 상자도 둘 (id = Claude Code의 작업 번호).
struct RoleItem: Equatable, Identifiable {
    var id: String
    var pack: String
    var role: String
    var title: String
    var state: String      // run · done · fail · ask (물음으로 끝나 답을 기다림)
    var steps: [ActivityItem]
    var reply: String      // 그 역할이 한 말 (따로 알리면 소리로 읽히고, 모아서 알리면 글로만 남는다)
    var gather: Bool       // Aide가 다른 역할과 모아서 답한다
    var open: String? = nil // 상자 안 버튼 글자 (로그인하기, 탭 열기): 누르면 그 일의 탭을 앞으로 띄운다 (/api/role/open)
    var model: String = ""  // 그 역할의 세션이 쓰는 모델 (Sonnet · Opus · Haiku): Aide 상자의 배지처럼 보인다
    var asks = false        // 끝 보고가 사용자에게 묻거나 부탁한다: 접지 않는다
    // 물음으로 끝난 상자 (2026-12-07, src/asks.ts): 상황 설명, 답 버튼 둘, 지금 읽어 준 물음인지, 답, 누가 이어받았는지
    var context = ""
    var body = ""           // 물음 위의 보고 글 전체: 펼치면 보인다
    var yes = ""
    var no = ""
    var listening = false   // Aide가 방금 이 물음을 읽었다: 말로 답하면 여기로 간다
    var answer = ""
    var takenBy: [String] = []
    var skipped = false
    var stale = false       // 지난 세션의 답 안 한 물음: 곧 보관함으로 옮겨진다 (src/box-tidy.ts)
    var unheard = false     // 끝 보고를 아직 안 들음 (2026-12-07, src/inbox.ts): 끝난 일로 치지 않고 "보고 대기"로 보인다
    var hearKey = ""        // 그 보고의 대기함 줄: 카드에 "지금 듣기 · 넘기기"가 붙는다
    var hearTour = false    // 점검을 통과한 둘러보기가 있는 보고: "둘러보기 · 말로 설명"
    var waiting: Bool { state == "ask" && answer.isEmpty }
    /// 역할·프로젝트 없는 상자 (생각 에이전트 aide-self:think 등 에이드 자신). 화면에는 "PM at Aide"로 보인다
    /// (2026-12-07 사용자). 내부 이름(role "Aide", pack 없음)은 그대로 둔다.
    var isSelf: Bool { role == "Aide" && pack.isEmpty }
    var shownRole: String { isSelf ? "PM" : roleName(role) }
    var shownPack: String { isSelf ? "Aide" : pack }
    /// 개요에 쓰는 이름: 생각 에이전트는 "고민"
    var askName: String { role == "Aide" && ["고민", "되물음", "Thinking", "Follow-up"].contains { title.hasPrefix($0) } ? L.t("고민", "Thinking") : shownRole }
    /// 답한 뒤 상자에 남는 한 줄
    var answeredLine: String {
        if answer.isEmpty { return "" }
        if skipped { return L.t("답: \(answer) · 건너뜀", "Answer: \(answer) · skipped") }
        if takenBy.isEmpty { return L.t("답: \(answer)", "Answer: \(answer)") }
        let who = takenBy.map(roleName).joined(separator: ", ")
        let ga = who.uppercased().hasSuffix("PM") ? "이" : "가"
        return L.t("답: \(answer) → \(who)\(ga) 이어서", "Answer: \(answer) → \(who) takes it")
    }
}

/// 못 들은 보고의 버튼 (2026-12-09, 쌓이는 카드 정리: 보고는 카드 한 곳에만 보인다). src/inbox.ts press
struct HearButtons: View {
    let r: RoleItem
    var body: some View {
        HStack(spacing: 5) {
            if r.hearTour {
                button("show", L.t("둘러보기", "Tour"), filled: true, help: L.t("화면에서 짚으며 설명해요", "Show it on screen"))
                button("tell", L.t("말로 설명", "Tell me"), filled: false, help: L.t("화면 없이 보고를 읽어요", "Read the report aloud"))
            } else {
                button("now", L.t("지금 듣기", "Hear"), filled: true, help: L.t("이 보고를 지금 들어요", "Hear this report now"))
            }
            button("skip", L.t("넘기기", "Skip"), filled: false, help: L.t("듣지 않고 빼요. 기록에는 남아요", "Don't read it; it stays in the record"))
        }
    }
    private func button(_ what: String, _ text: String, filled: Bool, help: String) -> some View {
        Button(action: { Overlay.shared.requestOpenRole("inbox:\(what):\(r.hearKey)") }) {
            Text(text).font(.system(size: 10.5, weight: .semibold)).foregroundColor(filled ? paper : ink.opacity(0.75)).fixedSize()
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(Capsule().fill(filled ? ink : ink.opacity(0.08)))
        }.buttonStyle(.plain).help(help)
    }
}

/// 창 단추 (접기 · 닫기): 흰 바탕에 테두리와 그림자가 있는 네모. 둥근 칩(표시)과 모양이 다르고, 올리면 검게 바뀐다
struct WindowButton: View {
    let symbol: String
    let help: String
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 5, style: .continuous)
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 8.5, weight: .bold)).foregroundColor(hover ? .white : ink.opacity(0.8))
                .frame(width: 19, height: 18)
                .background(shape.fill(hover ? ink : Color.white))
                .overlay(shape.stroke(ink.opacity(0.3), lineWidth: 0.8))
                .shadow(color: ink.opacity(0.2), radius: 1.5, y: 1)
                .contentShape(shape)
        }.buttonStyle(.plain).help(help).onHover { hover = $0 }
    }
}

func closeHelp(_ r: RoleItem) -> String {
    r.state == "run" ? L.t("닫기: 이 일은 멈추고 안 해요", "Close: stop this work") : L.t("닫기: 이 일은 안 해요", "Close: not doing this")
}

extension View {
    /// 자르는 상자만 자른다. 아주 큰 모양으로 "안 자르기"를 하면 그림이 옅게 달라졌다 (픽셀로 비교했다)
    @ViewBuilder fileprivate func clipped<S: Shape>(to shape: S, if on: Bool) -> some View {
        if on { clipShape(shape) } else { self }
    }
}

/// 접힌 역할 상자 한 줄 (2026-12-07 사용자): 상태 · 역할 · 맡은 일 · 닫기. 줄을 누르면 다시 펼쳐진다.
/// 상자의 속만 그린다: 바탕 · 테두리 · 그림자는 roleBox가 열린 상자와 같이 그린다 (여기에도 두면 두 겹이 된다)
struct FoldedRoleRow: View {
    let r: RoleItem
    let open: () -> Void
    /// 일하는 중이면 지금 단계, 못 들은 보고면 "보고 대기", 아니면 맡은 일
    private var line: String {
        if r.state == "run" { return r.steps.last.map { "\(r.title) · \($0.title)" } ?? r.title }
        if r.unheard { return r.title }
        return r.answer.isEmpty ? r.title : r.answeredLine
    }
    private var icon: String {
        r.state == "run" ? "ellipsis.circle" : r.state == "ask" ? "questionmark.circle.fill" : r.state == "fail" ? "xmark.octagon.fill"
            : r.unheard ? "ellipsis.bubble.fill" : r.skipped ? "minus.circle" : "checkmark.circle"
    }
    var body: some View {
        HStack(spacing: 7) {
            Button(action: open) {
                HStack(spacing: 7) {
                    Image(systemName: icon).font(.system(size: 13))
                        .foregroundColor(ink.opacity(r.unheard || r.state == "ask" || r.state == "fail" ? 1 : r.skipped ? 0.35 : 0.5))
                    Text(r.shownRole).font(.system(size: 11, weight: .bold)).foregroundColor(soulColor(r.shownRole)).lineLimit(1).fixedSize()
                    Text(line).font(.system(size: 11.5, weight: .medium)).foregroundColor(ink.opacity(0.65)).lineLimit(1).truncationMode(.tail)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.down").font(.system(size: 8.5, weight: .bold)).foregroundColor(ink.opacity(0.4))
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).help(r.title)
            if r.unheard && !r.hearKey.isEmpty { HearButtons(r: r) }
            if let o = r.open, !o.isEmpty {
                Button(action: { Overlay.shared.requestOpenRole(r.id) }) {
                    Text(o).font(.system(size: 10.5, weight: .semibold)).foregroundColor(paper).lineLimit(1).fixedSize()
                        .padding(.horizontal, 7).padding(.vertical, 3).background(Capsule().fill(ink))
                }.buttonStyle(.plain).help(L.t("이 일의 탭 열기", "Open this work's tab"))
            }
            WindowButton(symbol: "xmark", help: closeHelp(r)) { Overlay.shared.requestCloseRole(r.id) }
        }
        .padding(.leading, 12).padding(.trailing, 8).frame(width: 386, height: 30)
    }
}

/// Aide 자신의 대답에 달린 버튼 (지식 지도): Aide 상자에 있다. 누르면 /api/role/open?task=… (cc/main.ts openTask).
/// 역할의 답 버튼은 그 역할 상자에 있다 (2026-12-07).
struct RoleOffer: Equatable, Identifiable {
    var task: String
    var label: String
    var role: String
    var id: String { task }
}

/// 끝난 일 보고의 대기열 (2026-12-06, src/inbox.ts): 대화 중에 끝난 역할의 보고는 바로 말하지 않고 여기 기다린다.
/// 줄마다 "지금 듣기"는 그 보고를 먼저 읽고, "넘기기"는 읽지 않고 뺀다 (/api/role/open?task=inbox:now:<id> · inbox:skip:<id>).
struct InboxInfo: Equatable {
    /// tour: 점검을 통과한 둘러보기 대본이 있는 보고 (src/show.ts reportKind "ready"). 줄 버튼이 "둘러보기 · 말로 설명" 둘이다
    struct Item: Equatable, Identifiable { var id: String; var who: String; var title: String; var tour: Bool = false }
    var count: Int
    var roles: [String]
    var asked: Bool
    var later: Bool
    var items: [Item]
    /// 소리로 한 물음·제안이 답을 기다려서 목록의 보고를 묻지 않는 중 (2026-12-09, src/inbox.ts waiting)
    var waiting: Bool = false
}

/// 지난번에 하다 끊긴 일 (2026-12-06, src/resume.ts): 에이드가 켜질 때 찾는다 (재시작, 토큰 한도, 따로 도는 수집의 끊김).
/// "이어서 하기"는 그 역할을 이어 부르고, "그만두기"는 다시 묻지 않는다 (/api/role/open?task=resume:go · resume:drop).
struct ResumeInfo: Equatable {
    struct Item: Equatable { var who: String; var goal: String; var why: String }
    var count: Int
    var items: [Item]
    var asked: Bool
    var later: Bool
    var going: [Item] = []   // 지금 이어 맡기는 중: 그 역할 상자가 뜨면 빠진다 (2026-12-08)
    var failed = false       // items가 모두 이어 하지 못한 일
}

/// 다시 켜는 단계 (2026-12-09, D59, src/restart-view.ts): 역할 마무리 → 조용해지면 3초 → 저장하고 끄기 → 켜는 중 → 켜졌어요 → 끊긴 일 이어 맡기기.
/// until: 지금 단계가 끝나는 시각 (남은 초를 센다), since·est: 막대가 차는 처음과 예상 끝 (est가 없으면 막대만 움직인다).
struct RestartInfo: Equatable {
    struct Step: Equatable { var key: String; var text: String; var state: String }
    var steps: [Step]
    var box = false          // 상자만 다시 띄우는 것 (제목이 다르다)
    var until: Double?
    var upTo = false
    var since: Double?
    var est: Double?
    var now: Step? { steps.first { $0.state == "now" } }
    var over: Bool { !steps.isEmpty && steps.allSatisfy { $0.state == "done" } }
    /// 새 에이드가 뜨기 전까지: 다른 상자는 흐리게 막는다 (D73)
    var blocking: Bool { ["build", "drain", "quiet", "save", "off"].contains(now?.key ?? "") }
    /// 저장하기 전까지만 중단할 수 있다
    var cancelable: Bool { ["build", "drain", "quiet"].contains(now?.key ?? "") }
}

extension View {
    /// 다시 켜는 동안의 다른 상자: 흐리게, 눌리지 않게
    func restartBlocked(_ on: Bool) -> some View { opacity(on ? 0.35 : 1).allowsHitTesting(!on) }
}

struct ActivityItem: Equatable, Identifiable {
    var id: String
    var kind: String
    var icon: String
    var title: String
    var count: Int
    var details: [String]
    var link: String?
    var state: String
    var notes: [MemNote] = []   // 기억: 판단의 근거가 된 메모 전부 (그 자리에서 고친다)
}

/// 팩 안의 메모 한 줄. index는 팩 파일 memories 배열의 자리 (고칠 때 쓴다).
struct MemNote: Equatable, Identifiable {
    var pack: String
    var index: Int
    var text: String
    var common: Bool          // 롤 전용이 아닌 팩 공통 메모
    var key: String? = nil    // applicant.json 항목 ("facts.relocation") 또는 이력서 조각
    var title: String? = nil  // 판단 근거의 짧은 제목 (리로케이션). 누르면 내용이 펼쳐진다
    var readonly = false      // 이력서 조각: 보기만
    var id: String { key.map { "\(pack)#\($0)" } ?? "\(pack)#\(index)" }
}

struct WorkStep: Equatable, Identifiable {
    var text: String
    var state: String
    var id: Int
    var icon: String = ""   // http(s) 주소 · 파일 경로 · "sf:이름"
}

// 스킬 녹화 중 (recorder.ts). 최근 단계 몇 개만 보인다.
struct RecInfo: Equatable {
    var started: Date
    var count: Int
    var steps: [WorkStep]
}

struct UIList: Equatable {
    var title: String?
    var items: [String]
    var selected: Int?   // items 안의 0부터 세는 번호
}

final class OverlayState: ObservableObject {
    @Published var mode = "idle"
    @Published var level: Double = 0      // 0...1 마이크 크기
    @Published var roles: [RoleItem] = []   // 일하는 역할마다 상자 하나
    @Published var offers: [RoleOffer] = []  // 역할 보고의 버튼 (Aide 상자 안)
    @Published var inbox: InboxInfo?         // 기다리는 끝난 일 보고 (지금 듣기 · 나중에)
    @Published var resume: ResumeInfo?       // 지난번에 끊긴 일 (이어서 하기 · 그만두기)
    @Published var restart: RestartInfo?     // 다시 켜는 중의 단계 (D59)
    @Published var myTurn: Int = 0           // 커맨드 센터 작업 보드의 확인 필요 수 (2026-12-09, 20초마다)
    @Published var room: CGFloat = 0             // 상자 창이 쓸 수 있는 높이 (창 윗변에서 화면 바닥까지). 0이면 아직 모른다
    let spot = ScrollSpot()                      // 에이드 아래 상자들의 스크롤 자리
    // 펼침·접힘은 상자 앱을 다시 켜도 그대로 (2026-12-09, 이유: 열려 있던 카드가 접혀 있다): 바뀔 때마다 적고,
    // 다시 켠 뒤 상자 목록이 처음 오면 되살린다 (Overlay.syncFolds)
    @Published var minimized: [String: String] = [:] { didSet { UserDefaults.standard.set(minimized, forKey: "aide.box.minimized") } } // "–"로 한 줄로 접은 상자: id → 접을 때의 상태 (상태가 바뀌면, 예: 묻게 되면, 다시 펼친다)
    @Published var reading: String?              // 지금 소리로 읽는 보고의 상자
    @Published var userOpen: Set<String> = [] { didSet { UserDefaults.standard.set(Array(userOpen), forKey: "aide.box.userOpen") } } // 사용자가 접힌 줄을 눌러 펼친 상자
    /** 지난번 상자 앱이 적어 둔 펼침·접힘: 상자 목록이 처음 오면 한 번 되살린다 */
    var keptFolds: (open: Set<String>, minimized: [String: String])? = (
        Set((UserDefaults.standard.array(forKey: "aide.box.userOpen") as? [String]) ?? []),
        (UserDefaults.standard.dictionary(forKey: "aide.box.minimized") as? [String: String]) ?? [:])
    @Published var parked = 0                    // 오래 답이 없어 커맨드 센터로 옮긴 물음 수 (src/box-tidy.ts)
    @Published var foldedRoleTools: Set<String> = [] // 도구 줄을 접어 둔 역할 상자 (제목 한 줄만)
    @Published var sayBy: String?           // 지금 말하는 사람: 역할 상자의 id, 없으면 Aide
    @Published var ccEars = false         // 받아쓰기를 Claude Code가 듣는다 (이 앱의 마이크는 막대 · 자막 · 예비용)
    @Published var talkByClick = false    // 이번 듣기를 마이크 버튼으로 켰다: 끝내면 보내지 않고 입력칸에 글로 넣는다
    @Published var talkSince: Date?       // 말하기 모드를 켠 시각 (듣는 중에만 값이 있다: 상자에 흐른 시간을 보여 준다)
    @Published var heard = ""             // 받아쓴 말
    @Published var reply = "" { didSet { saidLog.add(reply) } } // Aide의 대답 (전체 글: 한 번에 보인다)
    // 앞서 한 말과 넘겨 보는 자리 (Said.swift). 말은 상자 앱을 다시 켜도 남는다
    @Published var saidLog = SaidLog((UserDefaults.standard.array(forKey: "aide.box.said") as? [String]) ?? []) {
        didSet { if saidLog.items != oldValue.items { UserDefaults.standard.set(saidLog.items, forKey: "aide.box.said") } } }
    @Published var said: Int?             // 지금 말하는 문장이 시작하는 자리 (reply 안에서, UTF-16 단위). 없으면 예전처럼 속도로만 따라간다
    @Published var sayTo: Int?            // 지금 말하는 문장이 끝나는 자리
    @Published var sayMs: Double?         // 지금 문장의 말소리가 이어지는 시간 (ms). 있으면 자막이 이 시간에 맞춰 따라간다
    @Published var sayAt: Double?         // 지금 문장의 소리가 시작하는 시각 (epoch ms). 글은 이보다 먼저 상자에 온다
    @Published var tool = ""              // 지금 쓰는 도구 (예: "브라우저 열기")
    @Published var pack: String?          // 지금 프로젝트 팩 (예: "Acme")
    @Published var role: String?          // 지금 역할 (예: "PM")
    @Published var list: UIList?          // 고를 것이 있을 때 아래로 내려오는 목록
    @Published var asks = false            // 에이드의 글이 답을 기다린다 (src/ask-buttons.ts boxButtons)
    @Published var picks: [String] = []   // 그 물음의 답 버튼 이름들: 네 · 아니요, 두 선택지, 열린 물음이면 없음 (직접 답하기만)
    @Published var receipt: String?       // 기억을 쓴 기록 한 줄
    @Published var steps: [WorkStep] = [] // 뒤에서 도는 작업 단계
    @Published var rec: RecInfo?          // 스킬 녹화 중
    @Published var compact = false        // 말이 끝난 뒤 녹화 줄만 남긴 상태
    @Published var mini = false           // 쉬는 중: 붓자국 원 + 연필만
    @Published var speed: Double = 1.0    // 말 속도 (배속 버튼)
    @Published var writing = false        // 쓰기 상자가 열려 있다
    @Published var draft = ""             // 쓰는 중인 글
    @Published var focusTick = 0          // 바뀌면 입력창에 커서를 둔다
    @Published var shot: String?          // 이번 말에 에이드가 본 화면 (스크린샷 파일 경로)
    @Published var shotImage: NSImage?
    @Published var shots: [String] = []          // 이번 말에서 본 화면들 (화면이 바뀌어 다시 찍으면 늘어난다)
    @Published var shotImages: [String: NSImage] = [:]
    @Published var shotIndex = 0                 // 지금 보는 장
    @Published var shotOpen = false              // 펼침: 새 화면이면 3초 펼치고 스스로 접힌다
    @Published var engineModel = ""              // 지금 생각하는 모델 (Haiku · Sonnet · Opus)
    @Published var engineCU = false              // 컴퓨터 유즈 켜짐
    @Published var shortcut: ShortcutMark?       // 모델 판단 없이 코드가 바로 보낸 말 (바로가기·스킬): 표시 + "이건 아니야"
    @Published var continuing: ContinueMark?     // 이번 말이 이어 받을 에이드의 마지막 물음 (✕로 새로 시작)
    @Published var replyOpen = false             // 다 말한 대답을 펼침 (말하는 동안만 크고, 끝나면 두 줄로 줄어든다)
    @Published var heardOpen = false             // 접힌 내 말을 펼침 (내 말은 한 번 보여 준 뒤 한 줄로 접힌다)
    @Published var notice: String?        // 입력줄 위에 잠깐 보이는 안내 (예: 입력된 내용이 없어요)
    @Published var why = ""                      // first run: one short reason under what Aide does now ("" hides it)
    @Published var light = ""                    // first run guide: the lit part of Aide's card ("mine", "now", "arrow"; "" none)
    @Published var activity: [ActivityItem] = [] // 이번 말에서 쓴 도구·기억
    @Published var expanded: Set<String> = []    // 펼친 활동 줄
    @Published var usageOpen = false             // Claude Code 사용량 칸을 폈다 (ClaudeUsage.swift)
    @Published var usage: [UsageRow]?            // 마지막으로 읽은 한도 (다시 펼 때 먼저 보이고 새로 읽는다)
    @Published var usageAt: Date?
    @Published var usageLoading = false
    @Published var historyAlways = false         // 설정 "히스토리 항상 보여주기" (기본 꺼짐: 도구 줄은 숨긴다)
    @Published var historyOpen: Set<String> = [] // role cards whose tool lines were opened with "History" (role card ids)
    @Published var textOpen: Set<String> = []    // "펼치기"로 긴 글을 연 곳 (역할 상자 id, "resume")
    @Published var activityHidden = false        // ✕로 이번 말 동안 숨김
    @Published var flashGone: Set<String> = []
    @Published var askField: String?             // 에이드가 물은 지원서 칸: 다음에 쓰는 글은 그 칸의 답이 된다   // 끝나고 사라진 도구 줄 (도구는 잠깐 나왔다 사라진다)
    var turnAt: Double = 0                       // 이번 말의 시각 (커맨드 센터에서 그 대화를 찾는 열쇠)
    var hold = false                      // 대답을 기다리는 중 (예: 녹화한 스킬 저장할까요?): 말이 끝나도 숨기지 않는다
}

// 에이드는 흑백과 은색이다 (2026-12-07, 이유: 흑백 톤, 흰색은 은빛에 가깝게).
// 역할 상자의 테두리는 프로젝트 색(packColor), 역할 이름과 갓은 역할 색(soulColor): 둘은 다른 것이다 (2026-12-07 사용자).
// 상태는 색이 아니라 굵기 · 명암 · 모양으로 가른다 (BoxEdge, roleStatus).
let ink = Color(white: 0.09)                                  // 검정: 글자, 누르는 것, 나를 기다리는 것
let paper = Color(red: 0.953, green: 0.956, blue: 0.964)      // 은빛 흰색
/// 상자 바탕: 위는 거의 희고 아래로 은색
let silverFill = LinearGradient(colors: [Color(red: 0.982, green: 0.984, blue: 0.990), Color(red: 0.916, green: 0.922, blue: 0.936)],
                                startPoint: .top, endPoint: .bottom)
/// 은색 테: 빛 받는 위는 밝고 아래는 짙다
private func silverEdge(_ dark: Double) -> LinearGradient {
    LinearGradient(colors: [Color(white: min(0.97, dark + 0.2)), Color(red: dark - 0.01, green: dark, blue: dark + 0.025), Color(white: min(0.95, dark + 0.12))],
                   startPoint: .topLeading, endPoint: .bottomTrailing)
}
/// 상자 테두리 = 상태. plain: 내 상자 · 메모 / aide: 에이드 / run: 일하는 중 / done: 끝남 / unheard: 보고 대기
/// ask: 답을 기다림 (검은 선) / live: 지금 듣는 중 (굵은 검은 선) / fail: 멈춤 · 실패 (끊긴 검은 선)
/// aideLive: 프로젝트 없는 생각 상자의 물음을 지금 듣는 중 (에이드 상자와 같은 은색, 굵게만)
enum BoxEdge {
    case plain, aide, aideLive, run, done, unheard, ask, live, fail
    var stroke: AnyShapeStyle {
        switch self {
        case .plain: return AnyShapeStyle(silverEdge(0.78))
        case .aide: return AnyShapeStyle(silverEdge(0.70))
        case .aideLive: return AnyShapeStyle(silverEdge(0.58))
        case .run: return AnyShapeStyle(silverEdge(0.62))
        case .done: return AnyShapeStyle(silverEdge(0.78))
        case .unheard: return AnyShapeStyle(ink.opacity(0.5))
        case .ask, .fail: return AnyShapeStyle(ink.opacity(0.9))
        case .live: return AnyShapeStyle(ink)
        }
    }
    var style: StrokeStyle {
        switch self {
        case .plain, .done: return StrokeStyle(lineWidth: 1)
        case .aide, .run: return StrokeStyle(lineWidth: 2)
        case .unheard: return StrokeStyle(lineWidth: 1.4)
        case .ask: return StrokeStyle(lineWidth: 1.8)
        case .live, .aideLive: return StrokeStyle(lineWidth: 3.5)
        case .fail: return StrokeStyle(lineWidth: 1.6, dash: [5, 4])
        }
    }
}
/// 멈추기: 검은 원 안의 흰 네모 (모양이 뜻이다)
struct StopDot: View {
    var size: CGFloat = 20
    var body: some View {
        ZStack {
            Circle().fill(ink).frame(width: size, height: size)
            RoundedRectangle(cornerRadius: 2).fill(Color.white).frame(width: size * 0.35, height: size * 0.35)
        }.frame(width: size + 4, height: size + 4).contentShape(Circle())
    }
}
private let boxWidth: CGFloat = 386        // 12 + 280 + 10 + 72 + 12
private let slotSpring = Animation.spring(response: 0.55, dampingFraction: 0.72) // 팩 꽂기·모자 쓰기: 보는 사람이 따라올 만큼

/// 화면에 보이는 역할 이름. 내부 이름(이벤트, 기억, 커맨드 센터 기록)은 그대로 둔다.
/// "Application Writer" → "Applier" (2026-12-02, 이유: 짧고 읽기 쉬운 이름, 두 언어 같은 이름)
func roleName(_ role: String) -> String {
    switch role.lowercased() {
    case "application writer": return "Applier"
    default: return role
    }
}
/// 팩(프로젝트) 색: 커맨드 센터(cc/app.html :root)의 프로젝트 색과 같게. 거기 없는 팩(Knowledge Map, Partnership)만 여기서 정했다.
/// 모르는 팩은 이름으로 정한 색.
func packColor(_ pack: String) -> Color {
    func hex(_ v: Int) -> Color { Color(red: Double((v >> 16) & 255) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255) }
    switch pack.lowercased().replacingOccurrences(of: " ", with: "") {
    case "jobsearch": return hex(0x5f9e7c)
    case "aide": return hex(0x1d1e22) // 에이드의 색은 먹빛 검정 (2026-12-06 사용자)
    case "knowledgemap", "knowmap": return hex(0xc0587a)
    case "partnership": return hex(0xd9825f)
    default:
        let h = Double(pack.lowercased().unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 360 }) / 360
        return Color(hue: h, saturation: 0.55, brightness: 1.0)
    }
}
private let ease = Animation.easeInOut(duration: 0.28)
private let quick = Animation.easeOut(duration: 0.16) // 누른 것에 대한 반응: 처음부터 빠르게 나타난다
private let drawerSpring = Animation.spring(response: 0.32, dampingFraction: 0.86)

/// 목소리 크기에 따라 움직이는 막대 네 개 (말하기 모드 표시). 소리가 없으면 납작하게 가라앉는다.
struct LevelBars: View {
    var level: Double
    var color: Color
    var height: CGFloat = 12
    private let k: [Double] = [0.55, 1.0, 0.75, 0.4]
    var body: some View {
        HStack(alignment: .center, spacing: 1.6) {
            ForEach(0..<4, id: \.self) { i in
                Capsule().fill(color).frame(width: 2.2, height: max(2.5, height * min(1, 0.2 + level * 1.8 * k[i])))
            }
        }
        .frame(height: height)
        .animation(.easeOut(duration: 0.12), value: level)
    }
}

struct OrbView: View {
    @ObservedObject var s: OverlayState
    var aideHat = false // 쉬는 중의 작은 원: 이름표 없이 붓자국 원만
    var forPack: String? = nil
    var showRoleChip = true // 역할 상자는 이름을 제목 줄에 달아서 원 아래 칩은 뺀다 (2026-12-06, 사용자)
    var forRole: String? = nil // 역할 상자의 원: 그 역할의 모자와 이름 칩 (Aide 상자의 원과 같은 모양)
    @State private var bump: Double = 0 // 팩이 꽂힐 때 한 번 커졌다 돌아온다
    private var role: String? { forRole } // Aide 본체의 원은 늘 은색 Aide: 역할은 역할 상자에서만 보인다 (2026-12-06)

    // 쉬는 중에는 멈춘 그림 한 장이다: 매 프레임 다시 그리지 않는다 (EnsoView · GatView가 쉼에는 시계를 멈춘다).
    // 2026-11-26에 쟀다: 쉬는 동안에도 계속 그려서 Aide 앱이 11시간 46분 평균 CPU 35%를 썼다.

    var body: some View {
        // 2026-12-06, 이유: 에이드 = 닫히지 않는 수묵 붓자국 원, 역할 = 갓 쓴 혼불 (Look.swift). 예전의 일렁이는 동그라미와 모자는 뺐다.
        Group {
            if let role {
                GatView(role: role, state: s.mode == "idle" ? "rest" : "think", size: 44)
            } else {
                EnsoView(mode: s.mode, level: s.level, size: 72, typing: s.writing && !s.draft.isEmpty, white: aideHat, idleTurn: aideHat ? 40 : nil)
            }
        }
            .scaleEffect(1 + bump * 0.12)
            .frame(width: 72, height: 72)
            // 이름 칩은 동그라미 아래에 늘 달려 있다 (모자와 같은 규칙): 역할이 있으면 그 역할의 이름과 색, 없으면 흰 Aide 칩
            .overlay(alignment: .bottom) {
                Group {
                    if let role {
                        if showRoleChip { Text(roleName(role)).font(.system(size: 9.5, weight: .bold)).foregroundColor(.white)
                            .lineLimit(1).fixedSize()
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Capsule().fill(ink.opacity(0.9)))
                            .overlay(Capsule().stroke(Color.white.opacity(0.6), lineWidth: 0.6)) }
                    }
                }
                .shadow(color: .black.opacity(0.18), radius: 2, y: 1)
                .offset(y: 8)
                .id("label-\(role ?? "aide")")
                .transition(.opacity)
            }
            .animation(slotSpring, value: s.role)
        .onChange(of: s.pack) { _ in
            bump = 1
            withAnimation(.easeOut(duration: 0.7)) { bump = 0 }
        }
    }
}

// 고를 것이 있을 때 상자 아래로 내려오는 번호 목록
struct ListDrawer: View {
    let list: UIList

    private var items: [String] { Array(list.items.prefix(10)) }
    // 짧은 항목이 많으면 두 열로: 1~5 왼쪽, 6~10 오른쪽
    private var twoColumns: Bool { items.count >= 6 && items.allSatisfy { $0.count <= 18 } }

    private func row(_ i: Int) -> some View {
        let sel = list.selected == i
        let dim = list.selected != nil && !sel
        return Button(action: { Overlay.shared.sendText(items[i]) }) { rowBody(i, sel: sel, dim: dim) }
            .buttonStyle(.plain).help(L.t("이걸로 답하기", "Answer with this"))
    }

    private func rowBody(_ i: Int, sel: Bool, dim: Bool) -> some View {
        HStack(spacing: 7) {
            ZStack {
                Circle().fill(sel ? ink : ink.opacity(0.08)).frame(width: 18, height: 18)
                Text("\(i + 1)").font(.system(size: 10.5, weight: .bold, design: .rounded))
                    .foregroundColor(sel ? .white : ink.opacity(0.7))
            }
            Text(items[i]).font(.system(size: 12.5, weight: sel ? .semibold : .regular))
                .foregroundColor(ink.opacity(sel ? 1 : 0.85))
                .lineLimit(twoColumns ? 1 : 2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if sel {
                Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundColor(ink)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.horizontal, 6).padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(sel ? ink.opacity(0.1) : Color.clear))
        .opacity(dim ? 0.4 : 1)
        .scaleEffect(sel ? 1.03 : 1)
        .contentShape(Rectangle())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title = list.title, !title.isEmpty {
                Text(title).font(.system(size: 11, weight: .semibold)).foregroundColor(ink.opacity(0.5))
                    .lineLimit(1)
            }
            if twoColumns {
                let half = (items.count + 1) / 2
                HStack(alignment: .top, spacing: 6) {
                    VStack(spacing: 2) { ForEach(Array(0..<half), id: \.self) { row($0) } }
                    VStack(spacing: 2) { ForEach(Array(half..<items.count), id: \.self) { row($0) } }
                }
            } else {
                VStack(spacing: 2) { ForEach(Array(items.indices), id: \.self) { row($0) } }
            }
        }
        .padding(12)
        .frame(width: boxWidth, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(silverFill).overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(BoxEdge.plain.stroke, style: BoxEdge.plain.style)))
        .cardProbe("list")
        .animation(.spring(response: 0.3, dampingFraction: 0.75), value: list.selected)
    }
}

// 도구 아이콘: 앱 아이콘처럼 둥근 사각 타일. 주소 뒤 #bg=색&pad=여백&zoom=확대 (src/icons.ts)
struct ToolIcon: View {
    let src: String
    private let size: CGFloat = 20

    private var parts: (path: String, bg: Color, pad: CGFloat, zoom: CGFloat) {
        // 빈 주소("")도 안전하게: split은 빈 배열을 돌려주므로 components를 쓴다 (빈 주소 → 기본 아이콘)
        let bits = src.components(separatedBy: "#")
        var bg = src.hasPrefix("sf:") ? Color(white: 0.28) : Color.white, pad: CGFloat = 2, zoom: CGFloat = 1
        if bits.count > 1 {
            for kv in bits[1].split(separator: "&") {
                let p = kv.split(separator: "=").map(String.init)
                guard p.count == 2 else { continue }
                switch p[0] {
                case "bg": if let v = Int(p[1], radix: 16) { bg = Color(white: (0.299 * Double((v >> 16) & 255) + 0.587 * Double((v >> 8) & 255) + 0.114 * Double(v & 255)) / 255) } // 타일 색은 밝기만
                case "pad": pad = CGFloat(Double(p[1]) ?? 2)
                case "zoom": zoom = CGFloat(Double(p[1]) ?? 1)
                default: break
                }
            }
        }
        return (bits.first ?? "", bg, pad, zoom)
    }

    var body: some View {
        let p = parts
        let tile = RoundedRectangle(cornerRadius: 5.5, style: .continuous)
        let inner = (size - p.pad * 2) * p.zoom
        ZStack {
            if p.path.hasPrefix("sf:") {
                tile.fill(p.bg)
                Image(systemName: String(p.path.dropFirst(3))).font(.system(size: 10, weight: .bold)).foregroundColor(.white)
            } else {
                tile.fill(p.bg)
                if p.path.hasPrefix("http"), let url = URL(string: p.path) {
                    AsyncImage(url: url) { img in img.resizable().interpolation(.high).scaledToFit() } placeholder: { Color.clear }
                        .frame(width: inner, height: inner)
                } else if let img = NSImage(contentsOfFile: p.path) {
                    Image(nsImage: img).resizable().interpolation(.high).scaledToFit().frame(width: inner, height: inner)
                } else {
                    Image(systemName: "wrench.and.screwdriver.fill").font(.system(size: 9, weight: .bold)).foregroundColor(.black.opacity(0.6))
                }
            }
        }
        .grayscale(1) // 사이트 · 앱 아이콘도 흑백
        .frame(width: size, height: size)
        .clipShape(tile)
        .overlay(tile.stroke(ink.opacity(0.1), lineWidth: 0.5))
    }
}

// 에이드가 쓰는 도구들: 한 줄에 하나 (아이콘 · 하는 일 · 도는 중/끝)
struct ToolsView: View {
    let steps: [WorkStep]
    @State private var open = false   // 접힘: 지금 단계 한 줄만 (2026-12-04)
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if steps.count > 1 {
                Button(action: { withAnimation(smooth) { open.toggle() }; Overlay.shared.relayout() }) {
                    HStack(spacing: 3) {
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                        Text(open ? L.t("접기", "Less") : L.t("앞 단계 \(steps.count - 1)개", "\(steps.count - 1) earlier steps")).font(.system(size: 10.5, weight: .semibold))
                    }.foregroundColor(ink.opacity(0.45))
                }.buttonStyle(.plain)
            }
            ForEach(open ? steps : Array(steps.suffix(1))) { st in
                HStack(spacing: 8) {
                    ToolIcon(src: st.icon)
                    Text(st.text).font(.system(size: 11.5, weight: st.state == "fail" ? .bold : .medium, design: .monospaced))
                        .foregroundColor(ink.opacity(st.state == "done" ? 0.6 : 1))
                        .lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 4)
                    ZStack {
                        if st.state == "run" {
                            ProgressView().controlSize(.mini).scaleEffect(0.75).tint(ink)
                        } else {
                            Image(systemName: st.state == "done" ? "checkmark" : "xmark.octagon.fill")
                                .font(.system(size: st.state == "done" ? 10 : 12, weight: .bold))
                                .foregroundColor(ink.opacity(st.state == "done" ? 0.45 : 1))
                                .transition(.scale.combined(with: .opacity))
                        }
                    }
                    .frame(width: 14, height: 14)
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .animation(.easeOut(duration: 0.3), value: steps)
    }
}

// 스킬 녹화 줄: 깜빡이는 검은 기록 타일 · 기록 중 0:12 · 3단계 · 끝내기, 아래에 최근 단계 (도구 줄과 같은 모양)
struct RecBar: View {
    let rec: RecInfo
    @State private var on = false

    private func clock(_ now: Date) -> String {
        let s = max(0, Int(now.timeIntervalSince(rec.started)))
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ToolIcon(src: "sf:record.circle#bg=171717")
                    .opacity(on ? 1 : 0.55)
                    .animation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: on)
                    .onAppear { on = true }
                Text(L.t("기록 중", "Recording")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(ink)
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    Text("\(clock(ctx.date)) · \(L.t("\(rec.count)단계", rec.count == 1 ? "1 step" : "\(rec.count) steps"))")
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .foregroundColor(ink.opacity(0.5))
                }
                Spacer(minLength: 4)
                Button(action: { Overlay.shared.requestRecStop() }) {
                    Text(L.t("끝내기", "Stop")).font(.system(size: 11.5, weight: .semibold)).foregroundColor(.white)
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Capsule().fill(ink))
                }.buttonStyle(.plain).help(L.t("기록 끝내기", "Stop recording"))
            }
            if !rec.steps.isEmpty {
                ToolsView(steps: rec.steps)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ink.opacity(0.04)))
            }
        }
        .padding(12)
        .frame(width: boxWidth, alignment: .leading)
        .background(shape.fill(silverFill))
        .overlay(shape.stroke(ink.opacity(0.9), lineWidth: 1.8))
        .shadow(color: ink.opacity(0.2), radius: 10)
    }
}

// 생각 중: 점 세 개가 차례로
struct ThinkingDots: View {
    var label: String? = nil  // 지금 하는 일 (예: 이력서 올리는 중). 없으면 "생각 중"
    var body: some View {
        TimelineView(.animation) { ctx in
            let t = ctx.date.timeIntervalSinceReferenceDate
            HStack(spacing: 4) {
                Text(label ?? L.t("생각 중", "Thinking")).font(.system(size: 13, weight: .medium)).foregroundColor(ink.opacity(label == nil ? 0.45 : 0.7))
                    .lineLimit(2)
                ForEach(0..<3) { i in
                    Circle().fill(ink.opacity(0.45)).frame(width: 4, height: 4)
                        .opacity(0.3 + 0.7 * max(0, sin(t * 4 - Double(i) * 0.7)))
                }
            }
        }
    }
}

// 두 상자: 위는 내 말(왼쪽 끝 멈추기 버튼), 아래는 에이드(왼쪽 위 팩 → 모자 쓴 동그라미, 오른쪽에 말, 아래 도구)
struct OverlayView: View {
    @ObservedObject var s: OverlayState
    /// 창에 올릴 때: 내용을 창의 오른쪽 위에 붙인다 (크기를 잴 때는 붙이지 않는다)
    var pinned = false

    // 멈추기는 Aide가 일하는 동안만
    private var busy: Bool { ["thinking", "speaking", "tool", "working"].contains(s.mode) }
    private let replyWidth: CGFloat = boxWidth - 24 - 80 - 10   // 에이드 대답 글의 너비 (모자 동그라미 오른쪽)
    // 내가 한 말: 말하는 동안과 보낸 직후(에이드가 대답을 시작하기 전)에는 한 번 다 보여 주고, 그 뒤로는 한 줄로 접힌다 (2026-12-05 사용자)
    private var heardFolded: Bool { s.mode != "listening" && !s.heardOpen && (s.mode == "speaking" || !s.reply.isEmpty) }

    // 도구 줄: 작업 단계 + 쓴 기억(뇌) + AI가 쓰는 도구(공구)
    private var tools: [WorkStep] {
        s.steps // 도구 한 번 한 번은 모자 오른쪽 위로 지나가고, 기억은 메모 상자에 쌓인다
    }
    // Aide's card looks as it did with the History button closed. The button is gone;
    // a small arrow (ExpandButton) opens the memory used, the number of steps and each tool line. Without it, tool lines show only
    // with "always show history", or when the work stopped failed, and a list waiting for an answer (hold) is never hidden.
    private var stepsOpen: Bool { s.expanded.contains("__all_actions") }
    private var hasHistory: Bool { !actions.isEmpty || !memories.isEmpty }
    private var showSteps: Bool { !tools.isEmpty && (stepsOpen || s.historyAlways || s.hold || (!busy && tools.last?.state == "fail")) }
    private var showActions: Bool { (stepsOpen && hasHistory) || (!actions.isEmpty && (s.historyAlways || (!busy && actions.last?.state == "fail"))) }
    private var canExpand: Bool { (hasHistory || !tools.isEmpty) && !(s.historyAlways && !actions.isEmpty) }
    private var historyBox: some View {
        ActionChips(s: s, items: actions, memories: memories)
            .padding(.horizontal, 8).padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink.opacity(0.035)))
    }
    // the memory box under Aide's card steps aside while the same lines are open inside the card
    private var showMemoryBox: Bool { showAide && !memories.isEmpty && !s.activityHidden && !(stepsOpen && !resumingOnly && !slim) }

    // 에이드 상자: 보낸 뒤(생각·말·일하는 중)이거나 대답이 남아 있을 때. 다시 듣기 시작하면 접힌다.
    private var showAide: Bool { s.mode != "listening" && (busy || !s.reply.isEmpty || s.saidLog.pin != nil || s.usageOpen || !tools.isEmpty || !actions.isEmpty || !s.offers.isEmpty || s.inbox != nil || s.resume != nil) }
    private let slide = Animation.easeInOut(duration: 0.3)
    private var asksQuestion: Bool {
        return s.asks || s.askField != nil
    }
    /// 답을 기다리는 역할들 (Aide 상자의 개요 한 줄: 누구의 물음인지만, 버튼은 그 역할 상자에)
    private var waitingNames: [String] {
        var seen: [String] = []
        for r in s.roles where r.waiting && !seen.contains(r.askName) { seen.append(r.askName) }
        return seen
    }
    private var flashes: [ActivityItem] { s.activity.filter { $0.kind != "memory" && !s.flashGone.contains($0.id) } }
    private var memories: [ActivityItem] { s.activity.filter { $0.kind == "memory" } }
    private var actions: [ActivityItem] { s.activity.filter { $0.kind != "memory" } }

    /// tint: 프로젝트 색 테두리 (역할 상자). 굵기 · 끊긴 선은 edge 그대로다.
    private func panel<C: View>(_ edge: BoxEdge = .plain, tint: Color? = nil, probe: String, clips: Bool = false, @ViewBuilder _ c: () -> C) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return c().padding(12)
            .frame(width: boxWidth, alignment: .leading)
            .clipped(to: shape, if: clips) // 줄어드는 동안 나가는 글이 상자 밖(아래 카드 위)에 그려지지 않게
            .background(shape.fill(silverFill))
            .cardProbe(probe)
            .overlay(shape.strokeBorder(tint.map { AnyShapeStyle($0) } ?? edge.stroke, style: edge.style).allowsHitTesting(false))
            .shadow(color: ink.opacity(0.18), radius: 12, y: 5)
    }

    // 내 말 상자: 왼쪽 끝 = 멈추기(일하는 중) 또는 마이크(듣는 중), 오른쪽 = 내 말 (말하는 동안 실시간)
    // 내 상자: 위에는 내가 한 말(5줄, 스크롤), 아래에는 입력줄 (쓰기 + 보내기 + 🎤). Claude 앱의 입력 상자처럼 한 상자.
    private var listening: Bool { s.mode == "listening" }
    private func clock(_ sec: TimeInterval) -> String { let n = max(0, Int(sec)); return String(format: "%d:%02d", n / 60, n % 60) }

    // 말하기 모드 줄: 켜져 있는 동안만 입력줄 바로 아래에 보인다 (목소리 막대 · 흐른 시간 · 끄는 법)
    private var talkRow: some View {
        HStack(spacing: 6) {
            LevelBars(level: s.level, color: ink)
            Text(L.t("말하기 모드", "Speak mode")).font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink)
            if let since = s.talkSince {
                TimelineView(.periodic(from: since, by: 1)) { ctx in
                    Text(clock(ctx.date.timeIntervalSince(since))).font(.system(size: 11.5, weight: .medium).monospacedDigit()).foregroundColor(ink.opacity(0.7))
                }
            }
            Spacer(minLength: 6)
            Text(s.talkByClick ? L.t("한 번 더 누르면 입력칸에 글로 · 글을 쓰면 꺼져요", "Click again to put it in the box · typing turns it off")
                               : L.t("떼면 보내기 · 글을 쓰면 꺼져요", "Release to send · typing turns it off"))
                .font(.system(size: 10.5)).foregroundColor(ink.opacity(0.45)).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
    }

    private var heardToggle: some View {
        Button(action: { withAnimation(smooth) { s.heardOpen.toggle() }; Overlay.shared.relayout() }) {
            HStack(spacing: 3) {
                Image(systemName: s.heardOpen ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                Text(s.heardOpen ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold))
            }.foregroundColor(ink.opacity(0.45)).fixedSize()
        }.buttonStyle(.plain).transition(.opacity)
    }

    private var mine: some View {
        panel(listening ? .ask : .plain, probe: "mine") {
            // 입력줄은 늘 맨 위 같은 자리. 내가 한 말은 그 아래에 붙는다 (상자는 아래로만 자란다)
            VStack(alignment: .trailing, spacing: 8) {
                // 입력창 하나: 글 칸 오른쪽 안에 보내기, 맨 오른쪽에 녹음 (Claude Code의 입력창과 같은 순서). 버튼은 세로 가운데.
                // 아이콘은 한 식구: 같은 크기의 원, 잉크색. 보내기 = 채운 원, 녹음 = 테두리 원. 흰 네모가 든 원은 "멈추기"일 때만.
                HStack(alignment: .center, spacing: 4) {
                    WriteField(s: s)
                    Button(action: { Overlay.shared.sendDraft() }) {
                        ZStack {
                            Circle().fill(s.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && s.mode != "listening" ? ink.opacity(0.14) : ink).frame(width: 24, height: 24)
                            Image(systemName: "arrow.up").font(.system(size: 11, weight: .semibold)).foregroundColor(paper)
                        }.frame(width: 28, height: 28).contentShape(Circle())
                    }.buttonStyle(.plain).help(L.t("보내기 (⏎)", "Send (⏎)"))
                    // 이 자리는 늘 마이크다: 켜면 검게 채워지고, 끄면 빈 마이크. 에이드가 말하거나 일하는 중에 눌러도 마이크다
                    // (끼어들어 말하기). 멈추기(네모)는 에이드 상자 오른쪽 위에 따로 있다 (2026-11-26, 이유: 둘을 분리하자).
                    Button(action: { Overlay.shared.micButton() }) {
                        ZStack {
                            if listening {
                                // 말하기 모드 켜짐: 검게 채운 원 + 목소리에 따라 움직이는 막대 (꺼지면 아래의 빈 마이크로 돌아간다)
                                Circle().fill(ink).frame(width: 24, height: 24)
                                Circle().stroke(ink.opacity(0.2 + 0.6 * s.level), lineWidth: 2).frame(width: 28, height: 28)
                                LevelBars(level: s.level, color: .white, height: 11)
                            } else {
                                Circle().fill(paper).frame(width: 24, height: 24)
                                Circle().stroke(ink.opacity(0.22), lineWidth: 0.9).frame(width: 24, height: 24)
                                Image(systemName: "mic").font(.system(size: 11, weight: .semibold)).foregroundColor(ink.opacity(0.75))
                            }
                        }.frame(width: 28, height: 28).contentShape(Circle())
                    }.buttonStyle(.plain).help(s.mode == "listening" ? (s.talkByClick ? L.t("그만 듣고 입력칸에 글로 넣기", "Stop listening and put the text in the box") : L.t("그만 듣고 보내기", "Stop listening and send")) : L.t("말하기 (받아쓴 글이 입력칸에 들어와요)", "Speak (the text goes into the box)"))
                }
                .padding(.trailing, 6)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(listening ? ink.opacity(0.8) : ink.opacity(0.14), lineWidth: listening ? 1.4 : 0.8))
                if listening {
                    talkRow.transition(.opacity)
                }
                // 이어서: 지금 하는 말을 에이드의 마지막 물음에 대한 대답으로 받는다. ✕면 새로 시작 (2026-12-04).
                // 듣는 동안에는 에이드 상자가 숨으니 내 상자에, 내 말 바로 위에 둔다
                if let c = s.continuing {
                    ContinueRow(mark: c).transition(.opacity)
                }
                if !s.heard.isEmpty || s.mode == "listening" {
                  Group {
                    if heardFolded {
                        // 접힌 내 말: 한 줄 + 펼치기 (한 줄에 다 들어가면 단추 없이 그대로)
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(s.heard).font(.system(size: 13.5, weight: .medium)).foregroundColor(ink.opacity(0.92))
                                .lineLimit(1).truncationMode(.tail)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if lineCount(s.heard, size: 13.5, weight: .medium, width: boxWidth - 24) > 1 {
                                heardToggle
                            }
                        }
                        .frame(width: boxWidth - 24)
                    } else {
                        ScrolledText(text: s.heard.isEmpty ? L.t("듣는 중…", "Listening…") : s.heard, size: 13.5, weight: .medium,
                                     width: boxWidth - 24, color: ink.opacity(s.heard.isEmpty ? 0.45 : 0.92), align: .leading, lines: s.heardOpen ? 12 : 5)
                        // 왼쪽 정렬 (2026-12-03, 이유: 오른쪽 정렬이면 받아쓰는 글이 아랍어처럼 오른쪽부터 왼쪽으로 나온다)
                        if s.heardOpen && s.mode != "listening" { heardToggle }
                    }
                  }.guideLight(s.light == "mine")
                }
                if let n = s.notice {
                    Label(n, systemImage: "exclamationmark.circle.fill").font(.system(size: 12, weight: .bold)).foregroundColor(ink)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .transition(.opacity)
                }
            }
        }
    }

    // 에이드 상자: 테두리 = 지금 팩의 색 (그 팩 안에서 일한다), 팩 이름은 윗변에 붙은 탭
    /// 역할에게 맡긴 뒤의 Aide: 한 줄로 접힌다 (누구에게 맡겼는지, 몇 개 끝났는지). Aide가 직접 말할 때만 크게 펴진다.
    private var slim: Bool { !s.roles.isEmpty && s.offers.isEmpty && s.inbox == nil && s.resume == nil && (s.reply.isEmpty || s.sayBy != nil) && s.saidLog.pin == nil }
    // 생각 중은 세 낱말이라 작은 상자 (2026-12-04, 이유: 생각 중에는 큰 상자가 필요 없다). 지금 하는 일 한 줄, 펼치면 지난 단계도
    private var thinkingSmall: Bool { busy && s.saidLog.pin == nil && s.mode != "speaking" && s.reply.isEmpty && s.offers.isEmpty && s.inbox == nil && s.resume == nil }
    private var toolRunning: Bool { actions.contains { $0.state == "run" } }
    // 끊긴 일을 이어 맡기는 동안 (2026-12-08, 이유: 멈췄는지 부르는 중인지 알 수 없다): 말도 물을 것도 없으면 작은 상자에
    // 일하는 중의 원(번짐이 빨라진다, 돌지 않는다)과 "이어 하는 중 · 작업". 말하거나 다른 것이 있으면 큰 상자 안의 같은 줄(ResumeBar)
    private var resumingOnly: Bool {
        guard let r = s.resume, !r.going.isEmpty, r.items.isEmpty, s.saidLog.pin == nil else { return false }
        return s.mode != "listening" && s.mode != "speaking" && s.reply.isEmpty && s.offers.isEmpty && s.inbox == nil
    }
    private var aideResuming: some View {
        HStack(alignment: .center, spacing: 8) {
            EnsoView(mode: "working", size: 30)
            ResumingLines(going: s.resume?.going ?? [])
            CloseButton()
        }
    }
    private var aideThinking: some View {
            VStack(alignment: .leading, spacing: 6) {
                if let sc = s.shortcut { ShortcutRow(mark: sc) }
                HStack(spacing: 8) {
                    EnsoView(mode: s.mode, level: s.level, size: 30, typing: s.writing && !s.draft.isEmpty)
                    ThinkingDots(label: actions.isEmpty ? tools.last?.text : nil).frame(maxWidth: .infinity, alignment: .leading)
                    if canExpand || (s.historyAlways && !actions.isEmpty) { ExpandButton(s: s) }
                    Button(action: { Overlay.shared.requestStop() }) {
                        StopDot()
                    }.buttonStyle(.plain).help(L.t("멈추기 (말과 지금 하던 일. 역할은 제 상자에서)", "Stop (speech and the current turn; roles stop in their own box)"))
                }
                if stepsOpen && !tools.isEmpty { ToolsView(steps: tools) }
                if stepsOpen && hasHistory { historyBox } else { NowChip(items: actions, s: s) }
            }
    }
    private var aideSlim: some View {
        let n = s.roles.count, done = s.roles.filter { $0.state != "run" }.count
        let gather = s.roles.contains { $0.gather && $0.state == "run" }
        let running = n - done
        // 2026-12-07, 이유: 묻고 답을 기다리는데 "2개 중 0개 끝남"만 보였다. 메인이 생각하면 "생각 중"(지금 하는 일),
        // 아니면 맡긴 것을 말한다. 메인이 맡긴 역할을 기다리는 중(gather)이면 생각이 아니라 맡긴 것이다.
        let thinking = ["thinking", "tool", "working"].contains(s.mode) && !gather
        let handed = running > 0
            ? L.t("역할 \(running)개에게 맡겼어요\(done > 0 ? " · \(done)개 끝남" : "")\(gather ? " · 다 끝나면 모아서 알려 드려요" : "")",
                  "Handed to \(running) role\(running > 1 ? "s" : "")\(done > 0 ? " · \(done) done" : "")\(gather ? " · I'll sum up when all are done" : "")")
            : (n > 1 ? L.t("맡긴 일 \(n)개 모두 끝남", "All \(n) handed-off jobs done") : L.t("맡긴 일 끝남", "Handed-off job done"))
        let asking = waitingNames.joined(separator: ", ")
        let line = asking.isEmpty ? handed : L.t("답 기다림: \(asking)", "Waiting for you: \(asking)") + (running > 0 ? L.t(" · \(running)개 일하는 중", " · \(running) working") : "")
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                EnsoView(mode: s.mode, level: s.level, size: 30, typing: s.writing && !s.draft.isEmpty)
                VStack(alignment: .leading, spacing: 1) {
                    if thinking { ThinkingDots() }
                    else {
                        Text(line).font(.system(size: 12, weight: .semibold)).foregroundColor(ink.opacity(0.7)).lineLimit(1)
                            .contentTransition(.numericText())
                    }
                }
                Spacer(minLength: 0)
                UsageButton(s: s)
                SpeedButton(s: s)
                if busy {
                    Button(action: { Overlay.shared.requestStop() }) {
                        StopDot()
                    }.buttonStyle(.plain).help(L.t("멈추기 (말과 지금 하던 일. 역할은 제 상자에서)", "Stop (speech and the current turn; roles stop in their own box)"))
                }
                CloseButton()
            }
            // 메인이 생각하거나 도구를 쓰는 동안: 맡긴 뒤의 작은 상자에도 지금 하는 일 칩
            if thinking || toolRunning { NowChip(items: actions, s: s) }
            if s.usageOpen { UsagePanel(s: s) }
        }
    }

    /// 역할 상자 오른쪽 위의 창 단추 둘: 한 줄로 접기(–)와 닫기(✕) (2026-12-07, 이유: 접는 조작이 어색하다, 브라우저처럼 오른쪽에
    /// 작게, 칩과 달리 단추로 보이게, 그리고 안 할 일은 닫을 수 있게). 닫기 = "안 할래": 일하는 중이면 멈춘다 (coworker.ts closeBox)
    private func windowButtons(_ r: RoleItem) -> some View {
        HStack(spacing: 4) {
            WindowButton(symbol: "minus", help: L.t("한 줄로 접기", "Fold to one line")) {
                withAnimation(slide) {
                    s.userOpen.remove(r.id); s.minimized[r.id] = r.state
                }
                Overlay.shared.relayout()
            }
            WindowButton(symbol: "xmark", help: closeHelp(r)) { Overlay.shared.requestCloseRole(r.id) }
        }
    }

    private func stopRoleButton(_ r: RoleItem) -> some View {
        Button(action: { Overlay.shared.requestStopRole(r.id) }) {
            StopDot()
        }.buttonStyle(.plain).help(L.t("이 역할만 멈추기", "Stop this role"))
    }

    /// 일하는 중인 역할: 맡긴 뒤의 Aide 상자처럼 한 줄로 작게 (2026-12-03, 이유: 작업 중일 때는 메인 에이드 상자처럼 작게).
    /// 작은 모자 원 · 역할 이름과 맡은 일 · 지금 쓰는 도구 한 줄 · 멈추기 · 숨기기. 말이 생기거나 끝나면 큰 상자로 펴진다.
    private func roleSlim(_ r: RoleItem) -> some View {
        // 2026-12-05, 이유: 역할이 일하는 동안 무엇을 하는지 눈에 안 들어온다 (아이콘 없는 회색 한 줄). Aide 상자처럼 아래에
        // 아이콘 달린 도구 칩(ActionChips: 지금 도구 한 줄 + 개수, 누르면 지나온 도구 전부)을 둔다.
        // 2026-12-06, 이유: 지금 하는 일이 가장 중요. 예전에는 원 · 역할 칩 · 맡은 일 · 모델 · 접기 · 멈춤 · 숨기기가
        // 한 줄에 있어서 맡은 일이 일곱 글자("재시작 때 멈춘…")에서 잘렸다. 그래서 이름표(프로젝트 · 역할 · 모델)는 윗변에 걸친 탭으로
        // 올리고, 상자 안은 맡은 일(두 줄까지) + 그 오른쪽의 상태 버튼(멈추기 · 끝남 체크 · 멈춤) 하나, 그 아래 지금 쓰는 도구만 둔다.
        return VStack(alignment: .leading, spacing: 7) {
                // 답을 받아 같은 역할이 이어서 한다: 무엇이라고 답했는지 위에 작게 (2026-12-07, 답하면 상자가 반응)
                if r.state == "run" && !r.answer.isEmpty {
                    Text(r.answeredLine).font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink.opacity(0.5))
                        .lineLimit(1).truncationMode(.tail).transition(.opacity)
                }
                HStack(alignment: .center, spacing: 9) {
                    GatView(role: r.role, state: s.sayBy == r.id ? "speak" : r.state == "run" ? "think" : "rest", size: 44, mono: r.isSelf) // 갓 쓴 혼불: 일하는 동안 돈다
                    Text(r.title).font(.system(size: 13, weight: .semibold)).foregroundColor(ink.opacity(0.88))
                        .lineLimit(2).truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(r.title)
                    if let o = r.open, !o.isEmpty {
                        // 지원서 탭 열어 보기 · 로그인하기: 그 일의 탭을 앞으로 (/api/role/open)
                        Button(action: { Overlay.shared.requestOpenRole(r.id) }) {
                            Text(o).font(.system(size: 11, weight: .semibold)).foregroundColor(paper).lineLimit(1).fixedSize()
                                .padding(.horizontal, 9).padding(.vertical, 4)
                                .background(Capsule().fill(ink))
                        }.buttonStyle(.plain).help(L.t("이 일의 탭 열기", "Open this work's tab")).transition(.opacity)
                    }
                    roleStatus(r)
                }
                if r.unheard && !r.hearKey.isEmpty { HStack { Spacer(minLength: 0); HearButtons(r: r) } }
                if r.state == "ask" {
                    // 물음으로 끝난 일 (2026-12-07): 상황 설명, 물음, 답 버튼 둘. 답하면 버튼 대신 답이 보인다
                    askBlock(r).transition(.opacity)
                } else if r.state == "done" && !r.answer.isEmpty {
                    Text(r.answeredLine).font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink.opacity(r.skipped ? 0.45 : 0.72))
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(.opacity)
                } else if !(s.historyAlways || s.historyOpen.contains(r.id) || r.state == "fail") {
                    // 지난 도구 줄은 숨김이 기본 (2026-12-07). 일하는 동안에는 지금 하는 일 칩(아직 없으면 "생각 중")은 늘 보인다.
                    // 멈춘(막힌) 상자는 아래처럼 마지막 줄을 보인다
                    if r.state == "run" {
                        if r.steps.isEmpty { ThinkingDots() } else { NowChip(items: r.steps, s: s) }
                    } else if r.unheard {
                        Text(L.t("보고 대기", "Report waiting")).font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.45))
                    }
                } else {
                    Group {
                        if r.steps.isEmpty && r.state != "run" {
                            Text(r.unheard ? L.t("보고 대기", "Report waiting") : r.state == "fail" ? L.t("멈춤", "Stopped") : L.t("끝남", "Done")).font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.45))
                        } else if r.steps.isEmpty {
                            ThinkingDots()
                        } else {
                            ActionChips(s: s, items: r.steps, key: "role-steps-\(r.id)")
                        }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink.opacity(0.035)))
                }
            }
            .padding(.top, 5) // 윗변 탭의 아랫단이 모자를 가리지 않게
    }

    /// 열린 역할 상자의 윗변에 걸친 것: 프로젝트 탭 · 모델 · 히스토리 · 접기 · 닫기
    private func roleTabs<V: View>(_ card: V, _ r: RoleItem, open: Bool) -> some View {
        card
        // 윗변 왼쪽: 프로젝트 탭 (2026-12-06, 이유: 색만으로는 어느 프로젝트인지 헷갈린다) 바로 오른쪽에 역할 · 모델.
        // 모자는 역할, 탭은 프로젝트. 상자 사이 틈(18)에 걸친다. 숨기기는 오른쪽 위 꼭짓점에 작게.
        .overlay(alignment: .topLeading) {
            if open {
                HStack(spacing: 5) {
                    TagStrip(pack: r.shownPack, role: r.shownRole)
                }
                .offset(x: 14, y: -12).allowsHitTesting(false)
            }
        }
        // 모델: 오른쪽 위 구석에 작은 회색 글자 (접기·닫기 단추 왼쪽). 2026-12-06 사용자
        // 그 오른쪽에 "히스토리": 볼 도구 줄이 있고 지금 그 자리가 도구 줄인 상자에만 (물음 · 답 · 멈춤 상자에는 없다). 2026-12-07
        .overlay(alignment: .topTrailing) {
            if open {
                HStack(spacing: 4) {
                    if !r.model.isEmpty {
                        Text(r.model).font(.system(size: 9.5, weight: .medium)).foregroundColor(ink.opacity(0.5))
                            .padding(.horizontal, 6).frame(height: 16)
                            .background(Capsule().fill(paper))
                            .overlay(Capsule().stroke(ink.opacity(0.12), lineWidth: 0.6))
                            .allowsHitTesting(false)
                    }
                    if !s.historyAlways && !r.steps.isEmpty && r.state != "ask" && r.state != "fail" && !(r.state == "done" && !r.answer.isEmpty) {
                        HistoryButton(s: s, key: r.id)
                    }
                }
                .offset(x: -44, y: -9)
            }
        }
        .overlay(alignment: .topTrailing) { if open { windowButtons(r).offset(x: 4, y: -9) } }
    }

    /// 역할 상자의 상태 자리 (맡은 일 오른쪽, 늘 같은 자리): 일하는 중 = 멈추기(네모), 답 기다림 = 채운 물음표, 멈춤 = 채운 팔각 ✕,
    /// 보고 대기 = 채운 말풍선, 끝남 = 옅은 빈 원 체크, 건너뜀 = 더 옅은 빈 원 빼기
    private func roleStatus(_ r: RoleItem) -> some View {
        ZStack {
            if r.state == "run" {
                stopRoleButton(r).transition(.opacity)
            } else if r.state == "ask" {
                Image(systemName: "questionmark.circle.fill").font(.system(size: 17)).foregroundColor(ink)
                    .help(L.t("답을 기다려요", "Waiting for your answer")).transition(.opacity)
            } else if r.state == "fail" {
                Image(systemName: "xmark.octagon.fill").font(.system(size: 17)).foregroundColor(ink)
                    .help(L.t("멈춤", "Stopped")).transition(.opacity)
            } else if r.unheard {
                Image(systemName: "ellipsis.bubble.fill").font(.system(size: 17)).foregroundColor(ink)
                    .help(L.t("보고 대기: 끝났지만 보고를 아직 안 들었어요", "Report waiting: done, not heard yet")).transition(.opacity)
            } else if r.skipped {
                Image(systemName: "minus.circle").font(.system(size: 17)).foregroundColor(ink.opacity(0.35))
                    .help(L.t("건너뜀", "Skipped")).transition(.opacity)
            } else {
                Image(systemName: "checkmark.circle").font(.system(size: 17)).foregroundColor(ink.opacity(0.5))
                    .help(L.t("끝남", "Done")).transition(.opacity)
            }
        }.frame(width: 24, height: 24)
    }

    /// 긴 글의 펼치기 · 접기 (2026-12-07, 이유: 끊긴 채로 보면 알 수 없다)
    private func moreButton(_ key: String, open: Bool) -> some View {
        Button(action: { withAnimation(smooth) { if open { s.textOpen.remove(key) } else { s.textOpen.insert(key) } }; Overlay.shared.relayout() }) {
            HStack(spacing: 3) {
                Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                Text(open ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold))
            }.foregroundColor(ink.opacity(0.5)).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    /// 물음으로 끝난 역할 상자의 속: 맥락 한두 줄 · 물음 · 긍정 버튼과 아니요 버튼 (/api/role/open?task=ask:yes:… · ask:no:…)
    private func askBlock(_ r: RoleItem) -> some View {
        let w = boxWidth - 24
        let open = s.textOpen.contains(r.id)
        // 펼치면 맥락과 그 아래 보고 글 전체. 보고 글이 맥락뿐이면 한 번만 보인다
        let flat = { (t: String) in t.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }
        let more = !r.body.isEmpty && flat(r.body) != flat(r.context)
        let full = [flat(r.body).contains(flat(r.context)) ? "" : r.context, more ? r.body : (flat(r.body).contains(flat(r.context)) ? r.context : "")]
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        let folds = more || lineCount(r.context, size: 11.5, weight: .regular, width: w) > 3 || lineCount(r.reply, size: 12.5, weight: .semibold, width: w) > 3
        return VStack(alignment: .leading, spacing: 6) {
            if open && !full.isEmpty {
                // 아주 길면 상자 안에서 스크롤
                ScrolledText(text: full, size: 11.5, weight: .regular, width: w, color: ink.opacity(0.72), align: .leading, lines: 14, fromTop: true)
            } else if !r.context.isEmpty {
                Text(r.context).font(.system(size: 11.5)).foregroundColor(ink.opacity(0.6))
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // 물음 표시는 하나: 맡은 일 오른쪽의 상태 자리(roleStatus). 물음 글 앞에는 아이콘을 두지 않는다 (2026-12-07 사용자)
            if !r.reply.isEmpty {
                if open && lineCount(r.reply, size: 12.5, weight: .semibold, width: w) > 3 {
                    ScrolledText(text: r.reply, size: 12.5, weight: .semibold, width: w, color: ink.opacity(0.88), align: .leading, lines: 8, fromTop: true)
                } else {
                    Text(r.reply).font(.system(size: 12.5, weight: .semibold)).foregroundColor(ink.opacity(0.88))
                        .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if folds { moreButton(r.id, open: open) }
            if !r.answer.isEmpty {
                Text(L.t("답: \(r.answer) · 전하는 중", "Answer: \(r.answer) · passing it on"))
                    .font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink.opacity(0.6)).lineLimit(1)
            } else {
                HStack(spacing: 6) {
                    if r.listening {
                        Label(L.t("말로 답해도 돼요", "You can just say it"), systemImage: "waveform").font(.system(size: 10.5, weight: .bold)).foregroundColor(ink).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if !r.yes.isEmpty {
                        Button(action: { Overlay.shared.requestOpenRole("ask:yes:\(r.id)") }) {
                            Text(r.yes).font(.system(size: 11.5, weight: .semibold)).foregroundColor(paper).lineLimit(1).fixedSize()
                                .padding(.horizontal, 13).padding(.vertical, 5)
                                .background(Capsule().fill(ink))
                        }.buttonStyle(.plain)
                    }
                    if !r.no.isEmpty {
                        Button(action: { Overlay.shared.requestOpenRole("ask:no:\(r.id)") }) {
                            Text(r.no).font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink).lineLimit(1).fixedSize()
                                .padding(.horizontal, 13).padding(.vertical, 5)
                                .overlay(Capsule().strokeBorder(ink.opacity(0.35), lineWidth: 1))
                        }.buttonStyle(.plain)
                    }
                }
            }
        }
    }

    /// 오래 답이 없어 상자에서 뺀 물음 (2026-12-09): 커맨드 센터의 확인 필요에 있다. 누르면 그 화면
    private var parkedRow: some View {
        Button(action: { Overlay.shared.openBoard(kept: true) }) {
            HStack(spacing: 5) {
                Image(systemName: "archivebox").font(.system(size: 9.5, weight: .semibold))
                Text(L.t("보관 \(s.parked)개", "\(s.parked) set aside")).font(.system(size: 11, weight: .semibold)).lineLimit(1)
            }
            .foregroundColor(ink.opacity(0.65))
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Capsule().fill(paper))
            .cardProbe("parked")
            .overlay(Capsule().stroke(ink.opacity(0.12), lineWidth: 0.6))
            .shadow(color: ink.opacity(0.12), radius: 6, y: 2)
        }.buttonStyle(.plain).help(L.t("답 없이 30분이 지난 물음. 커맨드 센터의 확인 필요에서 답할 수 있어요", "Questions with no answer for 30 minutes: answer them in Command Center"))
    }

    /// 역할 상자: 늘 작게 (2026-12-05, 이유: 역할 상자는 누가 일하는지, 지금 쓰는 도구, 멈춤 버튼만). 역할의 말은 Aide가 받아서
    /// Aide 상자에서 한다 (cc/main.ts: 역할 보고는 메인에게 먼저 간다). 물음으로 끝나면 이 상자에 답 버튼 (2026-12-07).
    // 접힌 줄과 열린 상자도 같은 상자다 (바탕 · 테두리가 하나): 접고 펼 때 테두리가 아래 카드와 같이 자라고 줄어든다
    private func roleBox(_ r: RoleItem) -> some View {
        let open = unfolded(r)
        // 프로젝트 없는 생각 상자("PM at Aide")는 에이드 자신이다: 상태와 상관없이 에이드 상자의 은색 테두리, 듣는 중에만 굵게
        let edge: BoxEdge = r.isSelf ? (r.listening ? .aideLive : .aide) : r.listening ? .live : r.state == "ask" ? .ask : r.state == "fail" ? .fail : r.state == "run" ? .run : r.unheard ? .unheard : .done
        let line: BoxEdge = r.unheard ? .unheard : .done // 접힌 줄의 테두리
        let shape = RoundedRectangle(cornerRadius: open ? 14 : 10, style: .continuous)
        let card = ZStack(alignment: .topTrailing) {
            if open {
                roleSlim(r).padding(12).frame(width: boxWidth, alignment: .leading).transition(.opacity)
            } else {
                FoldedRoleRow(r: r) {
                    withAnimation(slide) { _ = s.userOpen.insert(r.id); s.minimized[r.id] = nil }
                    Overlay.shared.relayout()
                }.transition(.opacity)
            }
        }
        .clipShape(shape)
        .background(shape.fill(silverFill))
        .cardProbe("role:\(r.id)")
        // 테두리는 하나다: 접힘 · 열림에 따라 가지(if)로 갈아 끼우면 새 테두리가 다 된 크기로 먼저 그려져 두 겹으로 보인다.
        // 열린 상자는 안쪽으로(strokeBorder처럼 선 굵기의 반만큼), 접힌 줄은 가장자리에 걸쳐 긋는다
        .overlay(
            shape.inset(by: open ? edge.style.lineWidth / 2 : 0)
                .stroke(r.pack.isEmpty ? (open ? edge : line).stroke : AnyShapeStyle(packColor(r.pack).opacity(open ? (edge == .done ? 0.55 : 0.9) : (r.unheard ? 0.9 : 0.5))),
                        style: (open ? edge : line).style)
                .cardProbe("edge:\(r.id)")
                .allowsHitTesting(false)
        )
        .shadow(color: ink.opacity(open ? 0.18 : 0.1), radius: open ? 12 : 4, y: open ? 5 : 1)
        return roleTabs(card, r, open: open) // 상자를 가지(if)로 가르지 않는다: 갈라지면 접고 펼 때 새 상자가 된다
    }

    // 펼치는 것은 새로 생긴 카드(Overlay.openNew)와 사용자가 연 것(둘 다 userOpen), 지금 듣는 카드. 나머지는 한 줄 (2026-12-09)
    private func unfolded(_ r: RoleItem) -> Bool {
        s.userOpen.contains(r.id) || ((r.listening || s.reading == r.id) && s.minimized[r.id] != r.state)
    }

    // 접힌 줄이 잇달아 있으면 좁게 붙이고, 에이드 상자나 펼친 상자 곁은 boxGap 그대로
    private func roleGap(_ r: RoleItem) -> CGFloat {
        guard let i = s.roles.firstIndex(where: { $0.id == r.id }), i + 1 < s.roles.count, !unfolded(r), !unfolded(s.roles[i + 1]) else { return boxGap }
        return foldedGap
    }

    // 에이드가 앞서 한 말 넘겨 보기 (Said.swift): ‹ 3 / 8 ›
    private func turnSaid(_ move: (inout SaidLog) -> Void) {
        withAnimation(smooth) { move(&s.saidLog) }
        Overlay.shared.relayout()
    }
    private func arrow(_ symbol: String, on: Bool, help: String, _ move: @escaping (inout SaidLog) -> Void) -> some View {
        Button(action: { turnSaid(move) }) {
            Image(systemName: symbol).font(.system(size: 9, weight: .bold)).foregroundColor(ink.opacity(on ? 0.55 : 0.18))
                .frame(width: 20, height: 18).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!on).help(help)
    }
    /// 상자 윗변, "확인 필요" 표시 왼쪽에 걸친다 (2026-12-10 사용자). live: 그 상자에 지금 보이는 말 (작은 상자는 없다)
    @ViewBuilder private func saidArrows(live: String) -> some View {
        let n = s.saidLog.items.count, i = s.saidLog.at(live: live)
        if s.saidLog.pin != nil || n > (live.isEmpty ? 0 : 1) {
            HStack(spacing: 2) {
                arrow("chevron.left", on: i > 0, help: L.t("앞서 한 말", "Earlier")) { $0.back(live: live) }
                if s.saidLog.pin != nil {
                    Text("\(i + 1) / \(n)").font(.system(size: 10, weight: .semibold).monospacedDigit()).foregroundColor(ink.opacity(0.55))
                    arrow("chevron.right", on: true, help: L.t("다음 말", "Later")) { $0.forward(live: live) }
                }
            }
            .padding(.horizontal, 2)
            .background(Capsule().fill(paper))
            .overlay(Capsule().stroke(ink.opacity(0.12), lineWidth: 0.6))
            .shadow(color: ink.opacity(0.12), radius: 2, y: 1)
        }
    }

    private var aideFull: some View {
            VStack(alignment: .leading, spacing: 10) {
                // 왼쪽 위: 말 속도 · 지금 모델 · 컴퓨터 유즈. 오른쪽 위: 멈추기 (에이드가 말하거나 일하는 동안만)
                HStack(alignment: .center, spacing: 6) {
                    EngineBadges(s: s, expand: canExpand)
                    if busy {
                        // 네모 든 검은 원 = 멈추기: 말과 메인이 지금 하던 일을 멈춘다. 뒤에서 일하는 역할은 그대로 (2026-12-07, 역할은 제 상자의 멈추기로)
                        Button(action: { Overlay.shared.requestStop() }) {
                            StopDot(size: 22)
                        }.buttonStyle(.plain).help(L.t("멈추기 (말과 지금 하던 일. 역할은 제 상자에서)", "Stop (speech and the current turn; roles stop in their own box)"))
                            .transition(.opacity)
                    }
                    CloseButton()
                }
                if s.usageOpen { UsagePanel(s: s).transition(.opacity) }
                // 바로가기: 이 말은 모델이 고르지 않고 코드가 바로 보냈다. 틀렸으면 "이건 아니야"로 되돌린다 (2026-12-04)
                if let sc = s.shortcut {
                    ShortcutRow(mark: sc).transition(.opacity.combined(with: .move(edge: .top)))
                }

                HStack(alignment: .top, spacing: 10) {
                    // 왼쪽: 에이드의 붓자국 원과 이름표
                    ZStack(alignment: .leading) {
                        // 원(머리)을 손으로 누르면 쓰기다 (마이크는 켜지 않는다; 에이드가 말하던 중이면 말을 멈춘다).
                        // 말하기는 오른쪽 command나 입력줄의 마이크 버튼으로만 켠다 (2026-11-26, 이유: 클릭은 쓰기, command는 말하기).
                        Button(action: { Overlay.shared.openWrite() }) {
                            OrbView(s: s).frame(width: 64, height: 64).contentShape(Circle())
                        }.buttonStyle(.plain).help(L.t("쓰기 (에이드의 말은 멈춰요)", "Write (Aide stops talking)"))
                        // (쓰기는 위 입력칸에서 한다: 에이드 상자 안에는 연필을 두지 않는다)
                    }
                        .padding(.top, 8)
                        .padding(.bottom, 12) // 이름 칩 자리 (늘 있다)
                        .frame(width: 80)
                    // 오른쪽: 에이드의 말 (말하면 그 말, 생각하면 점 세 개)
                    VStack(alignment: .leading, spacing: 6) {
                        if let old = s.saidLog.shown, s.mode != "listening" {
                            // 넘겨 보는 중 (새 말이 오면 풀린다). 답 버튼은 지금 말의 것이라 감춘다
                            ScrolledText(text: old, size: 14, weight: .semibold, width: replyWidth, align: .leading, lines: 14, fromTop: true)
                                .id(s.saidLog.pin)
                        } else if !s.reply.isEmpty && s.mode != "listening" {
                            // 채팅처럼: 내 말은 오른쪽, 에이드 말은 왼쪽
                            // 화면 자리는 이유가 있어야 한다 (2026-12-04). 2026-12-05, 이유: 세 줄은 갑갑하다, 5줄은 보여야.
                            // 그래서 늘 5줄까지 보이고 (짧은 글은 글 길이만큼만), 5줄이 넘을 때만 펼치기 (펼치면 14줄, 그 너머는 스크롤)
                            SpokenText(s: s, width: replyWidth, lines: s.mode != "speaking" && s.replyOpen ? 14 : 5)
                                .transition(.asymmetric(insertion: .opacity, removal: .identity)) // 점과 글은 같은 자리: 나가는 쪽은 바로 비킨다
                            if s.mode != "speaking" && lineCount(s.reply, size: 14, weight: .semibold, width: replyWidth) > 5 {
                                Button(action: { withAnimation(smooth) { s.replyOpen.toggle() }; Overlay.shared.relayout() }) {
                                    HStack(spacing: 3) {
                                        Image(systemName: s.replyOpen ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                                        Text(s.replyOpen ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold))
                                    }.foregroundColor(ink.opacity(0.45))
                                }.buttonStyle(.plain).transition(.opacity)
                            }
                            // 에이드가 물으면 바로 고를 수 있게: 네 · 아니요 · 직접 쓰기 (고를 목록이 따로 있으면 목록이 대신한다)
                            if !busy && (s.list == nil || s.askField != nil) && asksQuestion {
                                QuickAnswers(s: s).transition(.opacity)
                            }
                        }
                        // "생각 중": 아직 말이 없거나, 한마디 한 뒤에도 계속 일하는 동안. 지금 하는 일은 아래 칩에 보인다
                        if busy && (s.reply.isEmpty || s.mode != "speaking") {
                            ThinkingDots(label: actions.isEmpty && !showSteps ? tools.last?.text : nil).transition(.asymmetric(insertion: .opacity, removal: .identity))
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
                }
                // 지난번에 끊긴 일: 무엇이 끊겼는지와 "이어서 하기 · 그만두기"
                if let rs = s.resume {
                    ResumeBar(resume: rs, s: s).transition(.opacity)
                }
                // 답 기다림(누구) · 끝난 일 보고 N개, 그 아래 보고 목록(줄마다 지금 듣기 · 넘기기). 답 버튼은 역할 상자에 있다
                if s.inbox != nil || !waitingNames.isEmpty {
                    InboxBar(inbox: s.inbox, waiting: waitingNames, pack: s.pack).transition(.opacity)
                }
                if !s.offers.isEmpty {
                    OfferButtons(offers: s.offers, pack: s.pack).transition(.opacity)
                }
                // 아래 층: 도구
                if showSteps {
                    ToolsView(steps: tools)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ink.opacity(0.04)))
                        .transition(.opacity)
                }
                // 에이드가 한 일: 행동 칩 (말은 생각, 칩은 행동)
                if showActions {
                    historyBox.transition(.opacity)
                } else if (busy && (s.mode != "speaking" || toolRunning)) || !s.why.isEmpty {
                    // 접혀 있어도 지금 하는 일은 보인다. In the first run (a Why is set) also while Aide waits for the user
                    NowChip(items: actions, s: s).guideLight(s.light == "now").transition(.opacity)
                }
                if !s.why.isEmpty { WhyLine(text: s.why).padding(.top, -4).transition(.opacity) }
                // 에이드가 본 화면: 에이드 아래. 새로 찍으면 3초 펼치고 접힌다
                if !s.shots.isEmpty {
                    ShotStrip(s: s, width: boxWidth - 24)
                        .transition(.opacity)
                }
            }
    }

    /// 에이드 상자는 하나다: 작게(이어 하는 중 · 맡긴 뒤 · 생각 중)와 크게는 같은 상자의 속이 바뀌는 것이다. 상자를 갈아 끼우면
    /// 새 상자가 다 자란 크기로 먼저 나타나 아래 카드를 덮었다 (2026-12-23). 한 상자면 테두리가 아래 카드와 같이 자라고 줄어든다.
    private var aide: some View {
        let small = resumingOnly || slim || thinkingSmall
        return panel(.aide, probe: "aide", clips: true) {
            ZStack(alignment: .topLeading) {
                if resumingOnly { aideResuming.transition(.opacity) }
                else if slim { aideSlim.transition(.opacity) }
                else if thinkingSmall { aideThinking.transition(.opacity) }
                else { aideFull.transition(.opacity) }
            }
        }
        .overlay(alignment: .topTrailing) {
            if small && !resumingOnly { saidArrows(live: "").offset(x: -18, y: -9) }
        }
        .overlay(alignment: .topTrailing) { if !small { commandCenterButton.transition(.opacity) } }
        // 앞서 한 말 ‹ › 와 확인 필요 N (작업 보드): 커맨드 센터 화살표 왼쪽, 윗변에 걸쳐
        .overlay(alignment: .topTrailing) {
            if !small {
                HStack(spacing: 6) {
                    saidArrows(live: s.reply)
                    if s.myTurn > 0 { MyTurnPill(n: s.myTurn).transition(.opacity) }
                }.offset(x: -18, y: -9).transition(.opacity)
            }
        }
        // 팩 탭: 상자 윗변에 걸쳐 붙는다
        .overlay(alignment: .topLeading) {
            if !small, let pack = s.pack {
                TagStrip(pack: pack)
                    .id(pack)
                    .offset(x: 14, y: -12)
                    .transition(.asymmetric(insertion: .offset(y: -22).combined(with: .opacity), removal: .offset(y: -14).combined(with: .opacity)))
            }
        }
    }

    // 이 대화를 커맨드 센터에서 보기: 에이드 상자 오른쪽 위.
    // 덜 중요한 버튼: 회색, 상자 오른쪽 위 꼭짓점에 걸쳐 둔다 (글 자리를 차지하지 않게)
    private var commandCenterButton: some View {
        Button(action: { Overlay.shared.openCommandCenter() }) {
            Image(systemName: "arrow.up.forward").font(.system(size: 8.5, weight: .bold)).foregroundColor(ink.opacity(0.45))
                .frame(width: 18, height: 18)
                .background(Circle().fill(paper))
                .overlay(Circle().stroke(ink.opacity(0.12), lineWidth: 0.6))
                .shadow(color: ink.opacity(0.12), radius: 2, y: 1)
        }.buttonStyle(.plain).help(L.t("이 대화를 커맨드 센터에서 보기", "Open this conversation in Command Center"))
        .offset(x: 6, y: -6)
    }

    // 쉬는 중: 종이 위의 붓자국 원 + 손에 든 연필.
    // 원(머리)이나 연필을 누르면 쓰기 상자가 열린다 (마이크는 켜지 않는다). 말하기는 오른쪽 command.
    private var miniBox: some View {
        ZStack(alignment: .bottomLeading) {
            Button(action: { Overlay.shared.openWrite() }) {
                // 종이 바탕 없이 붓자국 원만 (2026-12-06, 사용자). 닫혀 있어도 상태(생각·말·듣기)대로 돈다.
                OrbView(s: s, aideHat: true)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help(L.t("Aide · 누르면 쓰기 · 말하기는 오른쪽 command · 끌어서 옮기기 · 두 번 클릭하면 원위치", "Aide · click to write · right command to speak · drag to move · double-click to reset"))
        }
        // 두 팔: 왼손에 연필(쓰기), 오른손에 command 키(말하기). 어느 쪽이든 한 번에 시작한다.
        .overlay(alignment: .leading) {
            arm("pencil", help: L.t("쓰기", "Write")) { Overlay.shared.openWrite() }.offset(x: 8, y: 17) // 몸에 살짝 겹치게: 손처럼
        }
        .overlay(alignment: .trailing) {
            arm("command", help: L.t("말하기 (오른쪽 command를 눌러도 돼요)", "Speak (or hold right command)")) { Overlay.shared.micButton() }.offset(x: -8, y: 17)
        }
        .overlay(alignment: .topTrailing) {
            if s.myTurn > 0 { MyTurnPill(n: s.myTurn, small: true).offset(x: 4, y: -2).transition(.opacity) }
        }
        .padding(.top, 4)
    }

    private func arm(_ symbol: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ZStack {
                Circle().fill(paper).frame(width: 17, height: 17)
                    .overlay(Circle().stroke(ink.opacity(0.14), lineWidth: 0.5))
                    .shadow(color: ink.opacity(0.22), radius: 2.5, y: 1)
                Image(systemName: symbol).font(.system(size: 8.5, weight: .bold)).foregroundColor(ink.opacity(0.85))
            }.contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    // 메모 상자 오른쪽 위의 두 버튼: 커맨드 센터에서 보기 · 이번 말 동안 숨기기
    private var boxButtons: some View {
        HStack(spacing: 4) {
            Button(action: { s.activityHidden = true; Overlay.shared.relayout() }) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundColor(ink.opacity(0.4))
                    .frame(width: 20, height: 20).background(Circle().fill(ink.opacity(0.06)))
            }.buttonStyle(.plain).help(L.t("이번 말 동안 숨기기", "Hide for this turn"))
        }
    }

    // 메모 상자: 에이드 대답 아래. 이번 판단의 근거가 된 메모를 보여 주고 그 자리에서 고친다. ✕로 이번 말 동안 숨김.
    private var activityBox: some View {
        panel(probe: "memory") {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(memories.enumerated()), id: \.element.id) { k, a in
                    ActivityRow(a: a, s: s, trailing: k == 0 ? AnyView(boxButtons) : nil)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
        }
    }

    // 늘 제자리: 내 상자(내 말 + 입력줄) → 에이드 대답 (각각 5줄, 스크롤)
    @ViewBuilder private var heads: some View {
        mine.restartBlocked(restarting).zIndex(3)
        // 다시 켜는 중: 내 상자 바로 아래 작은 상자 (에이드가 꺼져 있는 동안에도 이 앱은 남아 이것을 보인다)
        if let rs = s.restart {
            RestartBox(info: rs).zIndex(2.5).transition(cardFade)
        }
        // 나타날 때는 페이드만 (2026-11-26: 세로로 쌓인 상자가 미끄러지며 나오면 서로 밀어내 덜컹거렸다)
        if showAide || !s.roles.isEmpty || s.parked > 0 {
            aide.restartBlocked(restarting).zIndex(2).transition(.opacity)
        }
    }

    private var restarting: Bool { s.restart?.blocking == true }

    /// 열에 카드가 생기고 없어질 때: 아래 상자들이 자리를 다 비켜 준 뒤(slide 0.3초)에 흐려지며 나타나고, 없어질 때는 바로 없앤다.
    /// 옮기는 동안 흐려지며 나타나거나 사라지면 옮겨 가는 카드와 겹쳐 그려졌다 (2026-12-23)
    private var cardFade: AnyTransition { .asymmetric(insertion: .opacity.animation(.easeIn(duration: 0.15).delay(0.3)), removal: .identity) }

    private var hasBelow: Bool {
        !s.roles.isEmpty || s.parked > 0 || showMemoryBox || (s.list != nil && s.askField == nil)
    }

    // 에이드 아래에 쌓이는 것: 화면을 넘으면 이 부분만 스크롤한다 (BoxScroll.swift). 위 틈은 각자 갖는다 (스크롤해 갈 때 탭이 안 잘리게)
    private var below: some View {
        VStack(alignment: .trailing, spacing: 0) {
            // 일하는 역할마다 상자 하나. 새로 생긴 것일수록 위, 에이드 상자 바로 밑 (2026-12-09, 사용자)
            ForEach(s.roles.reversed()) { r in
                roleBox(r).padding(.top, roleGap(r)).scrollBox(r.id).zIndex(1.5).transition(cardFade)
            }
            if s.parked > 0 {
                parkedRow.padding(.top, boxGap).zIndex(1.45).transition(cardFade)
            }
            // 쓴 메모는 에이드 상자 아래에 하나씩 쌓인다
            if showMemoryBox {
                activityBox.padding(.top, boxGap).zIndex(1).transition(cardFade)
            }
            if let list = s.list, s.askField == nil {
                ListDrawer(list: list)
                    .padding(.top, boxGap).scrollBox("list")
                    .transition(cardFade)
                    .zIndex(0)
            }
        }
        .restartBlocked(restarting)
    }

    // 창에 올릴 때만 스크롤을 끼운다. 크기를 잴 때(pinned = false)는 다 펼친 높이가 나와야 한다.
    @ViewBuilder private var stack: some View {
        if pinned {
            PinnedStack(room: s.room > 0 ? s.room : .greatestFiniteMagnitude) {
                heads
                if hasBelow {
                    BoxScroll(spot: s.spot) { below }.scrollTail().transition(.opacity)
                }
            }
        } else {
            VStack(alignment: .trailing, spacing: 0) {
                VStack(alignment: .trailing, spacing: boxGap) { heads }
                if hasBelow { below }
            }
        }
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: 18) { // 에이드 상자 윗변의 팩 탭이 들어갈 틈
            if let rec = s.rec {
                RecBar(rec: rec).restartBlocked(restarting).transition(.opacity)
            }
            // 작은 원과 펼친 상자는 같은 자리에서 겹쳐서 바뀐다. 세로로 쌓으면 바뀌는 동안 둘이 같이 있어서
            // 새 상자가 아래에서 나타났다가 위로 올라붙는다 (사용자가 본 덜컹거림).
            ZStack(alignment: .topTrailing) {
                if s.mini && !s.writing && !s.compact {
                    miniBox.restartBlocked(restarting).transition(.opacity)
                } else if !s.compact {
                    stack.transition(.opacity)
                }
            }
        }
        .tint(ink) // 커서 · 글 선택 · 돌아가는 표시도 맥의 강조색 대신 검정
        .padding(.horizontal, 14).padding(.bottom, 18) // 그림자가 창 가장자리에서 잘리지 않게
        .fixedSize(horizontal: false, vertical: true)
        // 위쪽 고정은 애니메이션보다 "안쪽"에 둔다. 바깥에 두면 크기는 천천히 바뀌는데 자리는 바로 바뀌어서, 내용이
        // 가운데 맞춤처럼 움직인다: 상자가 42pt 커질 때 전체가 21pt 아래로 튀었다가 0.3초에 걸쳐 올라왔다
        // (2026-11-26, 화면을 75fps로 녹화해 프레임마다 상자 자리를 쟀다. 사용자가 본 "아래에서 위로" 덜컹거림).
        .frame(maxWidth: pinned ? .infinity : nil, maxHeight: pinned ? .infinity : nil, alignment: .topTrailing)
        .animation(slide, value: showAide)
        .animation(slide, value: s.restart == nil)
        .animation(slide, value: s.roles.map(\.id))
        .animation(slide, value: s.minimized)
        .animation(slide, value: s.userOpen)
        .animation(slide, value: s.parked)
        .animation(quick, value: slim)
        .animation(slide, value: memories.map(\.id))
        .animation(slide, value: s.list == nil)
        .animation(ease, value: s.rec == nil)
        .animation(quick, value: s.compact)
        .animation(quick, value: s.mini)       // 작은 원 ↔ 펼친 상자: 누르면 바로 반응하게 짧게
        .animation(quick, value: s.writing)
        .animation(ease, value: s.expanded)
        .animation(ease, value: s.activityHidden)
        .animation(quick, value: s.mode == "listening")
        // 상자 높이를 바꾸는 값의 애니메이션은 모두 여기(열 전체)에 건다. 카드 안에 걸면 카드는 천천히 자라고 줄어드는데 아래 상자들은
        // 한 번에 옮겨 가서, 줄어드는 동안 에이드 상자가 아래 카드를 덮었다 (2026-12-23)
        .animation(ease, value: s.heard)
        .animation(ease, value: s.reply)
        .animation(ease, value: s.mode)
        .animation(ease, value: tools)
        .animation(smooth, value: actions)
        .animation(smooth, value: s.roles)
        .animation(quick, value: busy)
        .animation(smooth, value: s.shots.isEmpty)
        .animation(slotSpring, value: s.pack)
        .animation(slotSpring, value: s.role)
        .animation(smooth, value: s.shortcut)
        .animation(smooth, value: s.why)
        .animation(smooth, value: s.continuing)
        .animation(smooth, value: s.offers)
        .animation(smooth, value: s.inbox)
        .animation(smooth, value: s.resume)
    }
}

/// 에이드 대답: 말하는 동안은 말 속도로 한 글자씩 나온다 (글이 말보다 앞서지 않게).
/// 말하지 않을 때(쓰기만 한 대답, 다 말한 뒤)는 바로 다 보인다. 5줄이 넘으면 위로 밀리며 말하는 데를 따라간다.
struct SpokenText: View {
    @ObservedObject var s: OverlayState
    let width: CGFloat
    var owner: String? = nil   // 역할 상자의 글이면 그 상자의 id (그 상자가 말할 때만 따라 진해진다)
    var text: String? = nil    // 역할 상자의 글 (없으면 Aide의 대답)
    var lines: CGFloat = 5     // 보이는 줄 수 (Aide 상자: 말하는 동안 5줄, 다 말하면 2줄)
    private var full: String { text ?? s.reply }
    private var talking: Bool { s.mode == "speaking" && s.sayBy == owner }
    // 대답 글은 전체가 한 번에 보인다 (흐리게). 목소리가 가 있는 데까지만 진하다: shown = 진한 글의 길이 (UTF-16 단위).
    // 지금 말하는 문장의 처음(said)과 끝(sayTo)은 에이드가 알려 주고, 그 사이는 목소리 속도로 따라간다.
    // 진하게 바뀌는 것은 글자 단위다 (2026-12-03 오후, 이유: 단어 단위 말고 글자 단위로. 오전에는 문장 → 단어였다). 눈이 귀보다 먼저:
    // 글자는 소리보다 조금 먼저 진해지고, 다음 줄로의 스크롤은 그 줄을 말하기 전에 끝난다 (사용자: 눈으로 먼저 보고 듣는다).
    // 문장 끝 무렵에는 스크롤이 다음 문장으로 미리 넘어간다 (다음 문장의 시작 시각은 그 소리를 틀 때 온다).
    // 소리가 시작하는 시각(sayAt)은 에이드가 알려 준다: 에이드는 문장을 상자에 먼저 보내고, 조금 뒤에 소리를 낸다.
    @State private var shown = 0
    @State private var look = 0    // 스크롤이 따라갈 자리: 진한 데보다 조금 앞 (그 줄이 소리보다 먼저 보이게)
    @State private var timer: Timer?
    @State private var last = ""  // 방금까지 보이던 글 (다른 대답으로 바뀌면 처음부터 다시 따라간다)
    @State private var localAt = 0.0 // 에이드가 sayAt을 주지 않았을 때: 이 문장을 받은 시각
    // 한국어 목소리가 1배속에서 1초에 읽는 글자 수쯤 (1.25배속에서 11자). 문장 길이(sayMs)를 모를 때만 쓴다.
    private let perSecondAt1x = 8.8
    private let tick = 1.0 / 30
    private let charAhead = 120.0   // 글자가 소리보다 먼저 진해지는 시간 (ms)
    private let lineAhead = 600.0   // 스크롤이 소리보다 먼저 가는 시간 (ms): 스크롤 애니메이션 0.4초가 소리 전에 끝난다
    private func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
    /// 그때(ms) 목소리가 가 있는 글자 자리 (UTF-16). past: 지금 문장이 끝난 뒤로도 같은 빠르기로 더 나아간다 (스크롤이 다음 문장을 미리 보게)
    private func charAt(_ full: String, at t: Double, past: Bool = false) -> Int {
        let n = full.utf16.count
        let a = min(s.said ?? 0, n), b = min(s.sayTo ?? n, n)
        guard b > a else { return a }
        let start = s.sayAt ?? localAt
        let dur = (s.sayMs ?? 0) > 200 ? s.sayMs! : Double(b - a) / (perSecondAt1x * s.speed) * 1000
        if t < start { return a }
        let f = (t - start) / max(dur, 1)
        let p = a + Int((Double(b - a) * (past ? f : min(1, f))).rounded(.down))
        return min(p, past ? n : b)
    }
    /// 진한 부분: 글자 중간(이모지 등)에서 끊기지 않게 글자 경계로 맞춘다
    private func lead(_ full: String) -> String {
        let n = min(shown, full.utf16.count)
        if n >= full.utf16.count { return full }
        let i = String.Index(utf16Offset: n, in: full)
        return String(full[..<full.rangeOfComposedCharacterSequence(at: i).lowerBound])
    }
    var body: some View {
        let full = self.full
        ScrolledText(text: full, size: owner == nil ? 14 : 13, weight: .semibold, width: width, align: .leading, lines: lines, lead: lead(full),
                     look: talking ? max(look, shown) : nil)
            .onAppear { sync(full) }
            .onChange(of: full) { sync($0) }
            .onChange(of: s.mode) { _ in sync(self.full) }
            .onChange(of: s.sayBy) { _ in sync(self.full) }
            .onChange(of: s.said) { _ in localAt = nowMs(); sync(self.full) }
            .onChange(of: s.sayAt) { _ in sync(self.full) }
            .onDisappear { timer?.invalidate() }
    }
    private func step(_ full: String) {
        let t = nowMs()
        // 진한 데는 뒤로 돌아가지 않는다 (앞 문장의 남은 글자는 다음 문장이 오면 다 진해진다)
        let w = charAt(full, at: t + charAhead)
        if w > shown { shown = w }
        let l = charAt(full, at: t + lineAhead, past: true)
        if l > look { look = l }
    }
    private func sync(_ full: String) {
        let n = full.utf16.count
        if !full.hasPrefix(last) && !last.hasPrefix(full) { shown = 0; look = 0 } // 이어 붙은 글이 아니라 새 대답이다
        last = full
        if shown > n { shown = n }
        // 이 글을 말하는 중이 아니면 다 진하다 (다 말했거나, 소리 없이 글만 온 대답, 다른 상자가 말하는 중)
        if !talking { timer?.invalidate(); timer = nil; shown = n; look = n; return }
        if localAt == 0 { localAt = nowMs() }
        // 지금 문장의 처음까지는 이미 말한 글이다. 진한 데가 그보다 앞서 있으면 그대로 둔다 (뒤로 가면 스크롤이 위로 튄다)
        if let said = s.said { let at = min(said, n); if shown < at { shown = at } }
        if look < shown { look = shown }
        step(full)
        guard timer == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: tick, repeats: true) { t in
            if !talking { t.invalidate(); timer = nil; shown = self.full.utf16.count; return }
            step(self.full)
        }
    }
}

/// 최대 5줄까지 보이고 넘치면 스크롤되는 글. 높이는 미리 계산한다 (창 크기를 정할 때도 같은 값이 나와야 해서).
/// 이 너비에 놓으면 몇 줄이 되나 (펼치기 단추가 필요한지: 보이는 줄보다 길 때만)
func lineCount(_ text: String, size: CGFloat, weight: NSFont.Weight, width: CGFloat) -> Int {
    let storage = NSTextStorage(string: text, attributes: [.font: NSFont.systemFont(ofSize: size, weight: weight)])
    guard storage.length > 0, width > 0 else { return 0 }
    let container = NSTextContainer(size: NSSize(width: width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    let lm = NSLayoutManager()
    lm.addTextContainer(container); storage.addLayoutManager(lm)
    lm.ensureLayout(for: container)
    var n = 0
    lm.enumerateLineFragments(forGlyphRange: NSRange(location: 0, length: lm.numberOfGlyphs)) { _, _, _, _, _ in n += 1 }
    return n
}

struct ScrolledText: View {
    let text: String
    let size: CGFloat
    let weight: NSFont.Weight
    let width: CGFloat
    var color: Color = ink
    var align: TextAlignment = .trailing
    var lines: CGFloat = 5
    var sizeFor: String? = nil // 높이는 이 글로 잰다 (한 글자씩 나오는 글: 다 나왔을 때의 높이를 미리 잡아 창 크기가 맞게)
    var lead: String? = nil    // 글의 앞부분 중 진하게 보일 데 (에이드 대답: 말한 데까지 진하고 나머지는 흐리다). nil이면 전부 한 색
    var look: Int? = nil       // 스크롤이 따라갈 자리 (UTF-16). 없으면 진한 데의 끝. 진한 데보다 앞서 있으면 그 줄이 소리보다 먼저 올라온다
    var fromTop = false        // 펼쳐 읽는 글: 끝으로 따라가지 않고 첫 줄부터 보인다

    private var font: NSFont { NSFont.systemFont(ofSize: size, weight: weight) }
    private var lineH: CGFloat { NSLayoutManager().defaultLineHeight(for: font) }
    private var fullH: CGFloat { height(of: text) }
    @State private var shownH: CGFloat = 0 // 화면에 실제로 그려진 글 전체의 높이 (줄 높이를 화면 기준으로 맞추려고 잰다)
    /// 글 전체를 이 너비로 놓았을 때 (전체 줄 수, 앞에서 n번째 글자(UTF-16)가 있는 줄의 번호). 줄 번호는 1부터, n이 0이면 0.
    /// 앞부분만 따로 재면 낱말이 다음 줄로 넘어가는 자리가 달라서 줄이 어긋난다: 전체를 놓고 그 글자의 줄을 찾는다.
    private func lines(upTo n: Int) -> (all: Int, at: Int) {
        let storage = NSTextStorage(string: text, attributes: [.font: font])
        guard storage.length > 0 else { return (0, 0) }
        let container = NSTextContainer(size: NSSize(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        let lm = NSLayoutManager()
        lm.addTextContainer(container); storage.addLayoutManager(lm)
        lm.ensureLayout(for: container)
        let target = n > 0 ? lm.glyphIndexForCharacter(at: min(n, storage.length) - 1) : -1
        var all = 0, at = 0
        lm.enumerateLineFragments(forGlyphRange: NSRange(location: 0, length: lm.numberOfGlyphs)) { _, _, _, range, _ in
            all += 1
            if target >= 0, NSLocationInRange(target, range) { at = all }
        }
        return (all, at)
    }
    private func height(of text: String) -> CGFloat {
        let r = (text as NSString).boundingRect(with: NSSize(width: width, height: .greatestFiniteMagnitude),
                                                options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
        return ceil(r.height) + 2
    }
    var body: some View {
        let h = min(sizeFor.map { height(of: $0) } ?? fullH, lineH * lines + 2)
        let done = lead.map { $0.count >= text.count } ?? true
        // 목소리가 가 있는 줄의 "다음 줄" 아랫변: 여기를 보이는 칸의 바닥에 맞춘다 (말하는 줄 아래로 한 줄이 미리 보인다).
        // 줄 높이는 화면에 그려진 높이로 센다: 계산한 높이와 조금 달라서, 그대로 쓰면 줄이 반쯤 잘려 보인다.
        let ln = lead.map { lines(upTo: max(look ?? 0, $0.utf16.count)) } ?? (all: 0, at: 0)
        let oneLine = ln.all > 0 && shownH > 0 ? shownH / CGFloat(ln.all) : lineH
        let at = min(CGFloat(ln.at + 1) * oneLine, shownH > 0 ? shownH : .greatestFiniteMagnitude)
        let scrolled = lead != nil && fullH > h && at > h + 1 // 위로 넘어간 줄이 있다
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: fullH > h) {
                VStack(spacing: 0) {
                    ZStack(alignment: .topLeading) {
                        (lead.map { Text($0).foregroundColor(color) + Text(String(text.dropFirst($0.count))).foregroundColor(color.opacity(0.36)) }
                            ?? Text(text).foregroundColor(color))
                            .font(.system(size: size, weight: Font.Weight(weight)))
                            .multilineTextAlignment(align)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(width: width, alignment: align == .trailing ? .trailing : .leading)
                            .background(GeometryReader { g in
                                Color.clear.onAppear { shownH = g.size.height }.onChange(of: g.size.height) { shownH = $0 }
                            })
                        // 진한 글이 끝나는 줄 (긴 대답은 목소리가 가 있는 줄을 따라 스크롤한다)
                        if lead != nil { Color.clear.frame(width: 1, height: 1).padding(.top, max(0, at - 1)).id("at") }
                    }
                    Color.clear.frame(height: 0).id("end")
                }
            }
            .frame(width: width, height: h)
            // 끝을 따라가는 글(받아쓰는 내 말)이 넘치면 높이를 애니메이션 없이 바꾼다. 상자의 애니메이션 안에서 글이 늘면 끝으로 옮기는
            // 순간에 글 전체의 높이가 아직 옛 값이라 새 줄까지 못 가서, 다음 자막이 올 때까지 맨 아랫줄 하나가 가려졌다
            // (2026-12-09, 이유: 말이 길어지면 지금 말하는 줄이 가려진다. scripts/test-heard-scroll.mts로 쟀다)
            .transaction { if lead == nil && !fromTop && fullH > h { $0.animation = nil } }
            // 넘친 줄은 가장자리에서 흐려진다 (반쯤 잘린 줄이 딱 끊겨 보이지 않게): 위는 지나간 줄, 아래는 아직 안 온 줄
            .mask(VStack(spacing: 0) {
                LinearGradient(colors: [.black.opacity(scrolled ? 0 : 1), .black], startPoint: .top, endPoint: .bottom).frame(height: 14)
                Color.black
                LinearGradient(colors: [.black, .black.opacity(lead != nil && fullH > h && !done ? 0 : 1)], startPoint: .top, endPoint: .bottom).frame(height: 14)
            })
            .onChange(of: text) { _ in if lead == nil && !fromTop { proxy.scrollTo("end", anchor: .bottom) } }
            // 줄이 바뀔 때만, 부드럽게 한 줄씩 따라간다 (글자마다 옮기면 한꺼번에 튄다). 말하는 줄의 다음 줄이 바닥에 온다:
            // 글은 늘 아래쪽에 맞춰져 있고, 아래에 다음 줄이 하나 미리 보인다. 다 말하면 끝으로 간다.
            .onChange(of: at) { _ in
                guard lead != nil, !done else { return }
                withAnimation(.easeInOut(duration: 0.4)) { proxy.scrollTo("at", anchor: .bottom) }
            }
            .onChange(of: done) { d in if d, lead != nil { withAnimation(.easeInOut(duration: 0.4)) { proxy.scrollTo("end", anchor: .bottom) } } }
            .onAppear { if !fromTop { proxy.scrollTo(done ? "end" : "at", anchor: .bottom) } }
        }
    }
}

extension Font.Weight {
    init(_ w: NSFont.Weight) {
        switch w {
        case .semibold: self = .semibold
        case .bold: self = .bold
        case .medium: self = .medium
        default: self = .regular
        }
    }
}

/// 활동 한 줄: 아이콘 · 제목 · ×N · 진행/완료 · 펼침 화살표. 누르면 상세가 펼쳐진다.
struct ActivityRow: View {
    let a: ActivityItem
    @ObservedObject var s: OverlayState
    var trailing: AnyView? = nil
    // 메모는 펼친 채로 시작한다 (근거를 바로 보고 고치게). 누르면 접힌다.
    private var open: Bool { s.expanded.contains(a.id) != !a.notes.isEmpty }
    private func sf(_ icon: String) -> String { icon.hasPrefix("sf:") ? String(icon.dropFirst(3)) : "wrench.and.screwdriver.fill" }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 6) {
            Button(action: {
                // expanded는 "기본과 반대로 둔 줄"이다 (메모는 기본 펼침): 있으면 빼고 없으면 넣는다
                if s.expanded.contains(a.id) { s.expanded.remove(a.id) } else { s.expanded.insert(a.id) }
                Overlay.shared.relayout()
            }) {
                HStack(spacing: 8) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 6, style: .continuous).fill(a.kind == "memory" ? ink.opacity(0.1) : ink.opacity(0.07))
                            .frame(width: 22, height: 22)
                        Image(systemName: sf(a.icon)).font(.system(size: 10, weight: .bold))
                            .foregroundColor(ink.opacity(a.kind == "memory" ? 0.9 : 0.65))
                    }
                    Text(a.title).font(.system(size: 12.5, weight: .medium)).foregroundColor(ink).lineLimit(1).truncationMode(.middle)
                    if a.count > 1 {
                        Text(a.kind == "memory" ? "\(a.count)" : "×\(a.count)").font(.system(size: 11, weight: .semibold)).foregroundColor(ink.opacity(0.5))
                            .padding(.horizontal, 5).padding(.vertical, 1).background(Capsule().fill(ink.opacity(0.06)))
                    }
                    Spacer(minLength: 0)
                    if a.state == "run" {
                        ProgressView().controlSize(.mini).scaleEffect(0.7).tint(ink)
                    }
                    if !a.details.isEmpty || a.link != nil || !a.notes.isEmpty {
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .bold)).foregroundColor(ink.opacity(0.35))
                    }
                }
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            .help(open ? L.t("접기", "Collapse") : L.t("펼치기", "Expand"))
            if let trailing { trailing }
          }
            if open {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(a.details.enumerated()), id: \.offset) { _, d in
                        Text(d).font(.system(size: 11.5)).foregroundColor(ink.opacity(0.62))
                            .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                    }
                    // 메모가 많으면 상자가 화면을 넘는다: 3개 넘으면 높이를 고정하고 안에서 스크롤
                    if a.notes.count > 3 {
                        ScrollView(.vertical, showsIndicators: true) {
                            VStack(alignment: .leading, spacing: 3) {
                                ForEach(a.notes) { n in NoteEditor(note: n, itemId: a.id, s: s) }
                            }.padding(.trailing, 6)
                        }
                        .frame(height: min(220, notesHeight(a.notes)))
                    } else {
                        ForEach(a.notes) { n in NoteEditor(note: n, itemId: a.id, s: s) }
                    }
                    if let link = a.link, link.hasPrefix("http") {
                        Button(action: { Overlay.shared.openLink(link) }) {
                            Image(systemName: "arrow.up.forward.square").font(.system(size: 12, weight: .semibold)).foregroundColor(ink)
                        }.buttonStyle(.plain).help(L.t("브라우저에서 열기", "Open in browser"))
                    }
                }
                .padding(.leading, a.notes.isEmpty ? 30 : 0)
                .transition(.opacity)
            }
        }
    }
}

/// 에이드 질문에 바로 답하기: 제안 답을 한 줄씩 (누르면 보낸다) + 그 아래 바로 쓰는 칸.
/// 지원서 칸을 물었으면 제안은 선택지·에이드가 고른 답, 그냥 질문이면 네 · 아니요.
struct QuickAnswers: View {
    @ObservedObject var s: OverlayState
    @State private var text = ""
    @FocusState private var focused: Bool
    private var picks: [String] {
        if s.askField != nil { return s.list?.items ?? [] }
        return s.picks // 버튼 이름은 코드(src/ask-buttons.ts)가 정해 보낸다
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(picks.enumerated()), id: \.offset) { i, p in
                Button(action: { Overlay.shared.sendText(p) }) {
                    HStack(spacing: 8) {
                        Text("\(i + 1)").font(.system(size: 10.5, weight: .bold, design: .rounded)).foregroundColor(ink.opacity(0.55))
                            .frame(width: 18, height: 18).background(Circle().fill(ink.opacity(0.07)))
                        Text(p).font(.system(size: 12.5, weight: .medium)).foregroundColor(ink)
                            .lineLimit(2).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up").font(.system(size: 9, weight: .bold)).foregroundColor(ink.opacity(0.3))
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(ink.opacity(0.1), lineWidth: 0.6))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
            // 바로 쓰는 칸: 누르지 않아도 여기에 쓰면 된다
            HStack(spacing: 6) {
                TextField(L.t("직접 답하기…", "Or type an answer…"), text: $text, axis: .vertical)
                    .textFieldStyle(.plain).font(.system(size: 12.5)).foregroundColor(ink)
                    .lineLimit(1...3)
                    .focused($focused)
                    .onSubmit { send() }
                    .onChange(of: focused) { f in if f { Overlay.shared.inputFocused() } }
                    .onChange(of: text) { _ in Overlay.shared.relayout() }
                Button(action: send) {
                    Image(systemName: "arrow.up").font(.system(size: 10, weight: .bold)).foregroundColor(.white)
                        .frame(width: 22, height: 22).background(Circle().fill(text.trimmingCharacters(in: .whitespaces).isEmpty ? ink.opacity(0.18) : ink))
                }.buttonStyle(.plain)
            }
            .padding(.leading, 9).padding(.trailing, 4).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(focused ? ink.opacity(0.6) : ink.opacity(0.1), lineWidth: focused ? 1 : 0.6))
        }
        .padding(.top, 4)
    }
    private func send() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        text = ""
        Overlay.shared.sendText(t)
    }
}

/// 메모들이 실제로 차지하는 높이 (스크롤 상자를 내용보다 크게 만들지 않으려고 미리 잰다)
func notesHeight(_ notes: [MemNote]) -> CGFloat {
    let font = NSFont.systemFont(ofSize: 11.5)
    let w = boxWidth - 24 - 6 - 14 - 11 - 20  // 상자 안쪽 − 스크롤 여백 − 메모 안쪽 − 점 − 저장 표시
    return notes.reduce(0) { h, n in
        if n.title != nil { return h + 26 }  // 제목 한 줄 (펼치면 다시 잰다)
        let r = (n.text as NSString).boundingRect(with: NSSize(width: w, height: .greatestFiniteMagnitude),
                                                  options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
        return h + ceil(r.height) + 10 + 3
    }
}

/// 메모 한 줄: 바로 고친다. ⏎ 또는 다른 곳을 누르면 저장, 비우고 저장하면 지운다.
struct NoteEditor: View {
    let note: MemNote
    let itemId: String
    @ObservedObject var s: OverlayState
    @State private var text = ""
    @State private var saved = false
    @FocusState private var focused: Bool
    @State private var open = false
    var body: some View {
        if let title = note.title {
            VStack(alignment: .leading, spacing: 3) {
                Button(action: { open.toggle(); Overlay.shared.relayout() }) {
                    HStack(spacing: 6) {
                        Circle().fill(note.readonly ? ink.opacity(0.25) : ink.opacity(0.75)).frame(width: 5, height: 5)
                        Text(title).font(.system(size: 12, weight: .medium)).foregroundColor(ink.opacity(0.85)).lineLimit(1)
                        Text(note.readonly ? L.t("이력서", "Resume") : note.key != nil ? L.t("지원자 정보", "Profile") : L.t("메모", "Note"))
                            .font(.system(size: 10)).foregroundColor(ink.opacity(0.4))
                        Spacer(minLength: 0)
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 8, weight: .bold)).foregroundColor(ink.opacity(0.3))
                    }.padding(.horizontal, 7).padding(.vertical, 5).contentShape(Rectangle())
                }.buttonStyle(.plain)
                if open {
                    if note.readonly {
                        Text(note.text).font(.system(size: 11.5)).foregroundColor(ink.opacity(0.7)).textSelection(.enabled)
                            .padding(.horizontal, 7).padding(.bottom, 4)
                    } else { editor }
                }
            }
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ink.opacity(0.035)))
        } else { editor }
    }
    private var editor: some View {
        HStack(alignment: .top, spacing: 6) {
            Circle().fill(note.common ? ink.opacity(0.25) : ink.opacity(0.75)).frame(width: 5, height: 5).padding(.top, 6)
            TextField("", text: $text, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.system(size: 11.5))
                .foregroundColor(ink.opacity(0.82))
                .lineLimit(1...8)
                .focused($focused)
                .onSubmit { save() }
                .onChange(of: focused) { f in if f { Overlay.shared.inputFocused() } else { save() } }
                .onChange(of: text) { _ in Overlay.shared.relayout() }
            if saved {
                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundColor(ink)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 7).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(focused ? Color.white : ink.opacity(0.035)))
        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(focused ? ink.opacity(0.45) : .clear, lineWidth: 1))
        .help(note.common ? L.t("프로젝트 공통 메모 · 눌러서 고치기", "Project-wide note · click to edit") : L.t("이 역할의 메모 · 눌러서 고치기", "Role note · click to edit"))
        .onAppear { text = note.text }
        .onChange(of: note.text) { t in if !focused { text = t } }
    }
    private func save() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t != note.text else { return }
        Overlay.shared.saveNote(note, text: t, itemId: itemId)
        withAnimation { saved = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { withAnimation { saved = false } }
    }
}

/// 앞에 있지 않은 패널에서도 첫 클릭이 바로 버튼에 닿게 한다 (접기·고치기가 한 번에 눌리게)
final class FirstMouseHost<V: View>: NSHostingView<V> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// 글을 쓸 수 있게 키보드를 받는 패널 (테두리 없는 패널은 기본으로 못 받는다)
final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    /// ⌘V/C/X/A/Z in the write box. The app is an accessory with no Edit menu and this panel never
    /// activates it, so AppKit has no key window to route these shortcuts to: send the edit action
    /// straight to this panel's focused field. Keys by position (keyCode), so it works with 한글 input too.
    func editShortcut(_ e: NSEvent) -> Bool {
        guard e.type == .keyDown, isKeyWindow || isVisible else { return false }
        let mods = e.modifierFlags.intersection([.command, .shift, .option, .control])
        guard mods == .command || mods == [.command, .shift] else { return false }
        let shift = mods.contains(.shift)
        let sel: Selector? = switch (e.keyCode, shift) {
        case (9, false): #selector(NSText.paste(_:))      // V
        case (8, false): #selector(NSText.copy(_:))       // C
        case (7, false): #selector(NSText.cut(_:))        // X
        case (0, false): #selector(NSText.selectAll(_:))  // A
        case (6, false): Selector(("undo:"))              // Z
        case (6, true): Selector(("redo:"))
        default: nil
        }
        guard let sel, let r = firstResponder else { return false }
        return r.tryToPerform(sel, with: self)
    }
    override func performKeyEquivalent(with e: NSEvent) -> Bool {
        editShortcut(e) || super.performKeyEquivalent(with: e)
    }
}

/// 쓰기 칸: 엔터 = 보내기, 시프트+엔터 = 줄바꿈, esc = 닫기
struct WriteField: View {
    @ObservedObject var s: OverlayState
    @FocusState private var focused: Bool
    var body: some View {
        TextField(L.t("에이드에게 쓰기…", "Write to Aide…"), text: $s.draft, axis: .vertical)
            .textFieldStyle(.plain)
            .font(.system(size: 14))
            .foregroundColor(ink)
            .lineLimit(1...4)
            .focused($focused)
            .padding(.leading, 10).padding(.vertical, 10)   // 상자(흰 바탕과 테두리)는 버튼까지 감싸는 바깥 줄이 그린다
            .onSubmit { Overlay.shared.sendDraft() }
            .onExitCommand { Overlay.shared.closeChat() }
            .onAppear { if s.writing { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { focused = true } } }
            .onChange(of: s.focusTick) { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { focused = true } }
            .onChange(of: focused) { f in if f { Overlay.shared.inputFocused() } }
            .onChange(of: s.draft) { d in
                if s.notice != nil { s.notice = nil }
                // 듣는 중에 글을 쓰기 시작하면 말하기 모드를 끈다 (Claude 입력창의 마이크처럼: 쓰는 것과 말하는 것은 한 번에 하나)
                if fnDown, !d.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { talkOffForTyping() }
                Overlay.shared.relayout()
            }
    }
}

final class Overlay {
    static let shared = Overlay()
    let state = OverlayState()
    private var panel: NSPanel?
    private var hideWork: DispatchWorkItem?
    private var shrinkWork: DispatchWorkItem?
    private var controlPath: String?
    private var controlStamp = Date.distantPast

    func setup(controlPath: String?) {
        self.controlPath = controlPath
        // 지난번 실행이 남긴 ui.json은 읽지 않는다 (재시작할 때 마지막 말이 다시 뜨지 않게)
        if let path = controlPath, let m = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date {
            controlStamp = m
        }
        // 내용은 창의 오른쪽 위에 붙인다. 창 크기는 직접 맞춘다 (커질 땐 바로, 작아질 땐 애니메이션이 끝난 뒤)
        let root = OverlayView(s: state, pinned: true)
        let host = FirstMouseHost(rootView: root)
        host.sizingOptions = []
        let p = KeyPanel(contentRect: NSRect(x: 0, y: 0, width: boxWidth, height: 120),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        // 창 그림자는 끈다: macOS가 창 전체(팩 탭 위 빈자리까지)에 검은 테두리처럼 그리고, 크기가 바뀐 뒤에야 늦게 따라온다.
        // 상자마다 SwiftUI로 그린 그림자·팩 색 빛만 쓴다.
        p.hasShadow = false
        p.level = .statusBar
        // 멈추기 버튼을 누를 수 있게 클릭은 받되, 포커스는 빼앗지 않는다 (nonactivatingPanel)
        p.ignoresMouseEvents = false
        p.becomesKeyOnlyIfNeeded = true
        p.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        // 내용 판(host)의 크기는 바꾸지 않는다: 화면보다 긴 판을 창의 위쪽에 붙여 두고, 창은 그 위에서 보이는 만큼만 자른다.
        // 창 크기에 맞춰 판 크기까지 바꾸면, 그 순간에 걸려 있던 애니메이션(도구 줄, 화면 사진 펼침…)이 내용 전체의 자리에도
        // 걸린다. 자리는 가운데 기준이라 창이 42pt 커질 때 내용이 21pt 아래로 튀었다가 0.3초에 걸쳐 올라왔다
        // (2026-11-26, 75fps 녹화로 쟀다. 사용자가 본 "가운데 맞춤처럼 왔다 갔다").
        // 너비도 같다: 판의 너비가 창을 따라가면, 작은 원(100pt)이 입력 상자(414pt)로 펼쳐질 때 원이 창의 왼쪽 끝으로
        // 두 프레임 튀었다 (2026-11-26, 60fps 녹화). 판은 넉넉히 넓게 두고 창의 오른쪽에 붙인다.
        let tall: CGFloat = 3000, wide: CGFloat = 1200
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: boxWidth, height: 120))
        holder.wantsLayer = true
        holder.layer?.masksToBounds = true
        host.frame = NSRect(x: boxWidth - wide, y: 120 - tall, width: wide, height: tall)
        host.autoresizingMask = [.minXMargin, .minYMargin] // 오른쪽 위에 붙은 채 크기는 그대로
        holder.addSubview(host)
        p.contentView = holder
        // 항상 떠 있고, 빈 곳을 잡아 끌면 옮겨진다. 옮긴 자리는 기억하고, 두 번 클릭하면 오른쪽 위로 돌아간다.
        panel = p
        NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: p, queue: .main) { [weak self] _ in
            self?.userMoved()
        }
        // 상자들이 화면을 넘으면 휠 · 트랙패드로 넘긴다. 상자 안의 제 스크롤(긴 글, 보고 목록, 메모) 위에서는 그쪽이 먼저다.
        NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] e in
            guard let self, e.window === self.panel,
                  self.wheel(at: e.locationInWindow, dy: e.scrollingDeltaY, precise: e.hasPreciseScrollingDeltas) else { return e }
            return nil
        }
        // SwiftUI 창은 배경 끌기가 먹히지 않는다: 마우스를 직접 따라가 창을 옮긴다 (버튼 클릭은 그대로 통과)
        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
            guard let self, let p = self.panel, e.window === p else { return e }
            switch e.type {
            case .leftMouseDown:
                // 채팅 상자가 열려 있어도 옮길 수 있다. 입력칸 안에서 누른 것은 글 선택이라 끌기로 보지 않는다.
                let hit = p.contentView?.hitTest(p.contentView!.convert(e.locationInWindow, from: nil))
                if self.state.writing, hit is NSText { self.dragStart = nil; return e }
                if e.clickCount == 2 && !self.state.writing { self.resetPosition(); return nil }
                self.dragStart = (NSEvent.mouseLocation, p.frame.origin)
            case .leftMouseDragged:
                guard let (m0, o0) = self.dragStart else { return e }
                let m = NSEvent.mouseLocation
                if abs(m.x - m0.x) + abs(m.y - m0.y) > 3 { self.dragged = true }
                p.setFrameOrigin(NSPoint(x: o0.x + m.x - m0.x, y: o0.y + m.y - m0.y))
                return nil
            default:
                self.dragStart = nil
                // 끈 뒤에는 버튼이 눌리지 않게. 옮긴 자리에서 화면 바닥까지의 높이가 달라졌으니 다시 맞춘다
                if self.dragged { self.dragged = false; self.place(); return nil }
            }
            return e
        }
        if controlPath != nil { state.mini = true; fadeIn() } // 대기 중에도 보이게 (작은 상자로)
        // esc: 채팅을 닫고 모자 쓴 원으로 돌아간다. 다른 앱을 보고 있어도 (손쉬운 사용 권한으로 받는 전역 키)
        let esc: (NSEvent) -> Bool = { [weak self] e in
            guard e.keyCode == 53, let self, self.panel?.isVisible == true, !self.state.mini || self.state.writing else { return false }
            DispatchQueue.main.async { self.closeChat() }
            return true
        }
        NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { e in _ = esc(e) }
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            if esc(e) { return nil }
            // ⌘V 등: 키 창이 없는 앱이라 AppKit이 입력칸까지 보내지 않는다. 여기서 직접 처리한다.
            if let p = self?.panel as? KeyPanel, e.window === p, p.editShortcut(e) { return nil }
            return e
        }
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.pollControl() }
        // 확인 필요 수 (aide 10.51): 커맨드 센터가 꺼져 있으면 0으로 두고 숫자를 안 보인다
        pollMyTurn()
        Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in self?.pollMyTurn() }
    }

    func pollMyTurn() {
        var q = URLRequest(url: URL(string: "http://127.0.0.1:8800/api/work-board/turn")!)
        q.timeoutInterval = 15
        URLSession.shared.dataTask(with: q) { [weak self] data, res, _ in
            var n = 0
            if (res as? HTTPURLResponse)?.statusCode == 200, let d = data,
               let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] { n = (o["n"] as? NSNumber)?.intValue ?? 0 }
            DispatchQueue.main.async { guard let self, self.state.myTurn != n else { return }; self.state.myTurn = n }
        }.resume()
    }

    /// "확인 필요 N"을 누름: 열린 커맨드 센터 탭을 작업 보드로 옮긴다 (src/open-cc.ts boardLink). 에이드가 답하지 않으면 새 탭
    func openBoard(kept: Bool = false) {   // kept: "보관 N개"로 들어오면 그 묶음 자리로
        let q = kept ? "&kept=1" : ""
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/cc/open?view=work\(q)")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 8
        URLSession.shared.dataTask(with: req) { _, res, _ in
            if (res as? HTTPURLResponse)?.statusCode == 200 { return }
            if let u = URL(string: "http://127.0.0.1:8800/#svc=cc/work\(q)") { DispatchQueue.main.async { _ = NSWorkspace.shared.open(u) } }
        }.resume()
    }

    private var away = false
    private func fadeIn() {
        guard let p = panel, !away else { return }
        if !p.isVisible || p.alphaValue < 1 {
            if !p.isVisible { place(immediate: true); p.alphaValue = 0 }
            p.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.22
                p.animator().alphaValue = 1
            }
        }
    }

    /// 항상 띄워 둔다: 숨기는 대신 그 자리에 남는다 (데모·점검 모드는 예전처럼 숨긴다)
    private var alwaysOn: Bool { controlPath != nil }

    // 사용자가 옮긴 자리: 화면 오른쪽 위 모서리에서 창 오른쪽 위 모서리까지의 거리
    private let anchorKey = "overlayAnchor"
    private var anchor: CGPoint? {
        get { (UserDefaults.standard.array(forKey: anchorKey) as? [Double]).flatMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil } }
        set { if let v = newValue { UserDefaults.standard.set([v.x, v.y], forKey: anchorKey) } else { UserDefaults.standard.removeObject(forKey: anchorKey) } }
    }
    private var placing = false
    private var dragStart: (NSPoint, NSPoint)?
    private var dragged = false

    private func userMoved() {
        guard !placing, let p = panel, let screen = stageScreen() else { return }
        let v = screen.visibleFrame
        anchor = CGPoint(x: p.frame.maxX - v.maxX, y: p.frame.maxY - v.maxY)
    }

    /// 연필: 쓰기 상자를 연다. 글을 쓰려면 창이 키보드를 받아야 한다 (앱을 앞으로 가져오지는 않는다)
    func openWrite(quiet: Bool = true) {
        // 쓰기 시작 = command를 누른 것처럼 에이드가 말을 멈춘다
        if quiet {
            var q = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/quiet")!)
            q.httpMethod = "POST"
            URLSession.shared.dataTask(with: q).resume()
        }
        state.writing = true
        state.mini = false
        hideWork?.cancel()
        fadeIn(); place()
        panel?.makeKey()
        state.focusTick += 1
        // 상자가 막 펼쳐지는 중이면 입력칸이 아직 없다: 펼쳐진 뒤 한 번 더 커서를 둔다
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.panel?.makeKey(); self?.state.focusTick += 1
        }
    }

    /// 입력창을 눌러 쓰기 시작: 접히지 않고, 창 끌기 대신 글자 고르기
    func inputFocused() {
        state.writing = true
        hideWork?.cancel()
    }

    func relayout() { place() }

    /// 휠 한 번 (창 안의 자리와 움직인 양). 상자들을 넘겼으면 true, 아니면 받던 뷰에게 그대로 보낸다.
    func wheel(at point: NSPoint, dy: CGFloat, precise: Bool) -> Bool {
        // 작은 원이나 녹화 줄만 보일 때는 넘길 상자가 없다 (지난 크기가 남아 있어도)
        guard state.spot.over, !state.compact, state.writing || !state.mini, let c = panel?.contentView else { return false }
        let hit = c.hitTest(c.convert(point, from: nil))
        if hit is NSScrollView || hit?.enclosingScrollView != nil { return false }
        state.spot.scroll(by: -dy * (precise ? 1 : 16))
        return true
    }

    // MARK: 접기
    /// 새로 생긴 카드는 펼친 채 시작: 처음 보는 번호만 userOpen에 넣는다 (BoxScroll.swift newCards)
    private func openNew(_ ids: [String]) {
        let (fresh, seen) = newCards(ids, seen: UserDefaults.standard.stringArray(forKey: "aide.box.seen"))
        UserDefaults.standard.set(seen, forKey: "aide.box.seen")
        if !fresh.isEmpty { state.userOpen.formUnion(fresh) }
    }

    /// 없어진 상자와 상태가 바뀐 상자의 접기 · 펼치기 표시는 지운다
    private func syncFolds() {
        let ids = Set(state.roles.map(\.id))
        if let k = state.keptFolds, !ids.isEmpty { // 다시 켠 뒤 처음: 끄기 전의 펼침·접힘 그대로
            state.keptFolds = nil
            state.userOpen.formUnion(k.open.intersection(ids))
            for (id, st) in k.minimized where ids.contains(id) { state.minimized[id] = st }
        }
        if !state.userOpen.isSubset(of: ids) { state.userOpen.formIntersection(ids) }
        let kept = state.minimized.filter { id, st in state.roles.contains { $0.id == id && $0.state == st } }
        if kept != state.minimized { state.minimized = kept; relayout() }
    }

    /// 활동 줄의 링크: 웹 주소는 기본 브라우저로, 파일은 Finder에서 보여 준다
    func openLink(_ link: String) {
        if link.hasPrefix("http"), let u = URL(string: link) { NSWorkspace.shared.open(u); return }
        let path = (link as NSString).expandingTildeInPath
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    /// 메모 한 줄 고치기 (빈 글이면 지우기). 화면은 바로 바꾸고, 파일은 에이드 서버가 고친다.
    func saveNote(_ n: MemNote, text: String, itemId: String) {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/memory")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["pack": n.pack, "index": n.index, "text": text]
        if let k = n.key { body["key"] = k }
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req).resume()
        guard let i = state.activity.firstIndex(where: { $0.id == itemId }) else { return }
        if text.isEmpty {
            // 지우면 뒤의 메모들은 한 자리씩 당겨진다
            state.activity[i].notes.removeAll { $0.id == n.id }
            for j in state.activity[i].notes.indices where state.activity[i].notes[j].pack == n.pack && state.activity[i].notes[j].index > n.index {
                state.activity[i].notes[j].index -= 1
            }
            state.activity[i].count = state.activity[i].notes.count
        } else if let j = state.activity[i].notes.firstIndex(where: { $0.id == n.id }) {
            state.activity[i].notes[j].text = text
        }
        place()
    }

    /// 끝난 도구 줄은 잠깐 보여 준 뒤 사라지게 한다
    private func scheduleFlashes() {
        for a in state.activity where a.kind != "memory" && a.state == "done" && !state.flashGone.contains(a.id) && !flashTimers.contains(a.id) {
            flashTimers.insert(a.id)
            let id = a.id, at = state.turnAt
            // 한꺼번에 끝나도 하나씩 차례로 4초씩 보이고 지나간다 (읽을 시간)
            let goneAt = max(Date(), nextFlashGone).addingTimeInterval(4)
            nextFlashGone = goneAt
            DispatchQueue.main.asyncAfter(deadline: .now() + goneAt.timeIntervalSinceNow) { [weak self] in
                guard let self else { return }
                self.flashTimers.remove(id)
                guard self.state.turnAt == at else { return }
                self.state.flashGone.insert(id)
                self.place()
            }
        }
    }
    private var flashTimers: Set<String> = []
    private var nextFlashGone = Date.distantPast
    private var lastTalk: Double = 0

    // ---------- 에이드가 본 화면 줄 ----------
    private var lastPointerAt: Double = 0
    private var shotCollapse: DispatchWorkItem?
    private var shotHover = false
    private var shotPinned = false   // 사용자가 직접 펼쳤으면 스스로 접지 않는다
    func setShots(_ list: [String]) {
        let fresh = list.filter { !state.shots.contains($0) }
        for p in list where state.shotImages[p] == nil { if let img = NSImage(contentsOfFile: p) { state.shotImages[p] = img } }
        state.shotImages = state.shotImages.filter { list.contains($0.key) }
        withAnimation(smooth) {
            state.shots = list
            if list.isEmpty { state.shotOpen = false; state.shotIndex = 0; shotPinned = false }
            else if !fresh.isEmpty { state.shotIndex = list.count - 1; state.shotOpen = true }
        }
        relayout()
        if !fresh.isEmpty && !shotPinned { scheduleShotCollapse() }
    }
    private func scheduleShotCollapse() {
        shotCollapse?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.shotHover { self.scheduleShotCollapse(); return } // 보는 중이면 기다린다
            withAnimation(smooth) { self.state.shotOpen = false }
            self.relayout()
        }
        shotCollapse = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: w)
    }
    func toggleShots() {
        shotCollapse?.cancel()
        withAnimation(smooth) { state.shotOpen.toggle() }
        shotPinned = state.shotOpen
        relayout()
    }
    func stepShot(_ d: Int) {
        let n = state.shots.count
        guard n > 0 else { return }
        withAnimation(smooth) { state.shotIndex = min(max(state.shotIndex + d, 0), n - 1); state.shotOpen = true }
        shotPinned = true
        shotCollapse?.cancel()
        relayout()
    }
    func holdShots(_ on: Bool) { shotHover = on }
    func showLarge(_ path: String) { LargeShot.show(path) }

    /// 더 깊게: 커맨드 센터의 에이드 탭에서 이번 대화를 연다 (도구 입력·결과, 쓰인 기억 전체, 시간, 토큰)
    /// 배속 버튼: 1.0 → 1.2 → … → 2.0 → 1.0. 다음 문장부터 그 속도로 말한다.
    func cycleSpeed() {
        let steps: [Double] = [1.0, 1.2, 1.4, 1.6, 1.8, 2.0]
        let next = steps.first(where: { $0 > state.speed + 0.01 }) ?? steps[0]
        state.speed = next
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/voice")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["speed": next])
        URLSession.shared.dataTask(with: req).resume()
    }

    func openCommandCenter() {
        // 에이드가 열린 커맨드 센터 탭을 "지금"으로 옮긴다 (src/open-cc.ts). 에이드가 답하지 않으면 새 탭으로 연다
        let at = Int(state.turnAt)
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/cc/open?turn=\(at)")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 8
        URLSession.shared.dataTask(with: req) { _, res, _ in
            if (res as? HTTPURLResponse)?.statusCode == 200 { return }
            let when = at > 0 ? at : Int(Date().timeIntervalSince1970 * 1000)
            if let u = URL(string: "http://127.0.0.1:8800/#aide-turn=\(when)") { DispatchQueue.main.async { _ = NSWorkspace.shared.open(u) } }
        }.resume()
    }

    /// 채팅 닫기 (esc): 듣는 중이면 녹음을 버리고, 쓰던 글·지난 말을 치우고 모자 쓴 원으로 접는다.
    /// 말하고 있으면 말을 멈춘다. 에이드가 하던 일은 그대로 두고, 대답이 오면 다시 펼쳐진다.
    func closeChat() {
        if fnDown { cancelled() }
        // 말하고 있으면 말도 멈춘다 (하던 일은 그대로)
        var q = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/quiet")!)
        q.httpMethod = "POST"
        URLSession.shared.dataTask(with: q).resume()
        hideWork?.cancel()
        state.writing = false
        state.draft = ""
        state.heard = ""
        state.saidLog.release()
        state.usageOpen = false
        state.mini = true
        place()
        panel?.resignKey()
    }

    func closeWrite() {
        state.writing = false
        state.draft = ""
        if state.mode == "idle" { state.mini = true }
        place()
        panel?.resignKey()
    }

    /// 쓴 글 보내기 = 에이드에게 그 말을 하는 것 (커맨드 센터 팝업 버튼과 같은 길)
    func sendDraft() {
        let text = state.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        // 듣는 중에 보내기: 쓴 글이 없으면 말한 것을 보내고, 있으면 녹음을 버리고 글을 보낸다.
        // (녹음을 켜 둔 채 글만 보내면 에이드 대답 소리까지 녹음돼 내 칸에 들어간다)
        if fnDown {
            // 보내기를 눌렀으니 보내는 것이다 (마이크 버튼으로 켠 녹음이어도 입력칸을 거치지 않는다)
            if text.isEmpty { talkByClick = false; released(); return }
            discardRecording()
        }
        guard !text.isEmpty else {
            // 빈 입력은 에이드에게 보내지 않는다
            state.notice = L.t("입력된 내용이 없어요.", "Nothing to send.")
            place()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                guard let self, self.state.notice != nil else { return }
                self.state.notice = nil; self.place()
            }
            return
        }
        state.notice = nil
        state.draft = "" // 입력창은 그대로 열어 둔다 (이어서 쓸 수 있게)
        sendText(text)
    }

    /// Claude Code 사용량 칸을 펴고 접는다. 펼 때마다 새로 읽는다 (30초 안에 읽은 것은 그대로)
    func toggleUsage() {
        withAnimation(smooth) { state.usageOpen.toggle() }
        relayout()
        guard state.usageOpen, !state.usageLoading, state.usageAt.map({ Date().timeIntervalSince($0) > 30 }) ?? true else { return }
        state.usageLoading = true
        ClaudeUsage.fetch { rows in
            DispatchQueue.main.async { [self] in
                state.usageLoading = false
                // 못 읽었으면 옛 숫자를 지금 것처럼 두지 않는다
                withAnimation(smooth) { state.usage = rows; state.usageAt = rows == nil ? nil : Date() }
                relayout()
            }
        }
    }

    /// 에이드에게 한마디 보내기 (쓰기 · 목록에서 고르기 · 빠른 대답 버튼이 같은 길).
    /// 에이드가 지원서 칸을 물은 뒤라면 그 칸의 답이라는 걸 붙여 보낸다.
    func sendText(_ said: String) {
        var text = said
        if let f = state.askField { text = L.t("\"\(f)\" 칸: \(said)", "\"\(f)\": \(said)"); state.askField = nil }
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/hear")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text])
        URLSession.shared.dataTask(with: req).resume()
        state.list = nil
        state.saidLog.release()
        setNow(mode: "thinking", heard: said, reply: "", tool: "")
    }

    /// 입력줄 아래에 안내 한 줄을 잠깐 보인다 (예: 마이크에서 소리가 안 들어와요)
    func showNotice(_ text: String, seconds: Double = 2.5) {
        DispatchQueue.main.async { [self] in
            state.notice = text
            state.mini = false
            fadeIn()
            place()
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
                guard let self, self.state.notice == text else { return }
                self.state.notice = nil; self.place()
            }
        }
    }

    /// 입력줄의 마이크 버튼: 누르면 듣고, 한 번 더 누르면 받아쓴 글을 입력칸에 넣는다 (보내지 않는다).
    func micButton() {
        if fnDown { released() } else { pressed(byClick: true) }
    }

    /// 받아쓴 글을 입력칸에 넣는다 (쓰던 글이 있으면 그 뒤에 잇는다). 커서를 두어 바로 고치거나 보낼 수 있게 한다.
    private var lastDictated: Double = 0
    func putDraft(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        let cur = state.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        state.draft = cur.isEmpty ? t : cur + " " + t
        state.heard = ""
        state.writing = true
        state.mini = false
        hideWork?.cancel()
        fadeIn(); place()
        panel?.makeKey()
        state.focusTick += 1
        // 커서는 글 끝에 둔다. 입력칸이 새로 커서를 받으면 글이 통째로 선택돼서, 한 글자만 쳐도 받아쓴 글이 다 지워진다.
        for delay in [0.2, 0.45] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                _ = self?.panel?.firstResponder?.tryToPerform(#selector(NSResponder.moveToEndOfDocument(_:)), with: nil)
            }
        }
    }

    /// 말하기 버튼: 오른쪽 command를 누른 것과 같다. 한 번 더 누르면 뗀 것과 같다.
    func toggleTalk() {
        if fnDown { released() } else { pressed() }
    }

    func resetPosition() {
        anchor = nil
        place(immediate: true)
    }

    private func fadeOut() {
        if alwaysOn {
            // 숨기는 대신: 지난 내 말 상자는 치우고 에이드 상자만 남긴다
            // 쓰다 만 글이 있으면 접지 않는다
            if state.mode == "idle" && state.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                state.heard = ""; state.mini = true; state.writing = false
                panel?.resignKey()
            }
            place(); if !(panel?.isVisible ?? false) { fadeIn() }; return
        }
        guard let p = panel, p.isVisible else { return }
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.35
            p.animator().alphaValue = 0
        }, completionHandler: { p.orderOut(nil); p.alphaValue = 1 })
    }

    // 지금 상태(애니메이션이 끝난 뒤)의 내용 크기
    private func contentSize() -> NSSize {
        let t0 = Date()
        defer { took("measure box", since: t0) }
        return NSHostingView(rootView: OverlayView(s: state)).fittingSize
    }

    // 무대 화면(Stage.swift)의 오른쪽 위에 둔다.
    // 내용이 커지면 창을 바로 키우고 (내용은 위에 붙어 있어 SwiftUI 애니메이션이 그대로 보인다),
    // 작아지면 애니메이션이 끝난 뒤 줄인다 (먼저 줄이면 접히는 목록이 잘린다).
    private var placedScreen = ""
    private func place(immediate: Bool = false) {
        guard let p = panel else { return }
        var size = contentSize()
        guard let screen = stageScreen() else { return }
        let v = screen.visibleFrame
        // 어느 화면에 떴는지 이벤트로 알린다 (화면이 바뀔 때만). 리허설 점검기가 읽는다.
        if screen.localizedName != placedScreen {
            placedScreen = screen.localizedName
            emit(["event": "placed", "screen": screen.localizedName])
        }
        // 기본: 오른쪽 위. 옮겼으면 그 자리의 오른쪽 위 모서리를 기준으로 (내용이 커져도 모서리는 그대로)
        let a = anchor ?? CGPoint(x: -16, y: -12)
        // 위(입력 상자)는 늘 같은 자리: 내용이 화면 아래로 넘치면 창을 위로 밀지 않는다.
        // 먼저 메모 상자를 접어 보고, 그래도 넘치면 창은 화면 바닥까지만 하고 에이드 아래 상자들이 스크롤한다.
        let top = min(v.maxY + a.y, v.maxY)
        // 에이드 아래의 상자들이 쓸 수 있는 높이 (녹화 줄이 위에 있으면 그만큼 뺀다). 넘치면 그 부분만 스크롤한다.
        let room = top - v.minY - (state.rec.map { NSHostingView(rootView: RecBar(rec: $0)).fittingSize.height + boxGap } ?? 0)
        if state.room != room { state.room = room }
        if size.height > top - v.minY {
            let open = state.activity.filter { !$0.notes.isEmpty && !state.expanded.contains($0.id) }
            if !open.isEmpty { open.forEach { state.expanded.insert($0.id) }; size = contentSize() }
            size.height = min(size.height, top - v.minY)
        }
        // 오른쪽 위 모서리를 기준으로 주어진 크기의 창 자리
        func rect(_ w: CGFloat, _ h: CGFloat) -> NSRect {
            var x = v.maxX + a.x - w
            x = min(max(x, v.minX), v.maxX - w)
            return NSRect(x: x, y: top - h, width: w, height: h)
        }
        let frame = rect(size.width, size.height)
        shrinkWork?.cancel()
        let setTo = { [weak p, weak self] (f: NSRect) in
            guard let p, let self else { return }
            self.placing = true
            p.setFrame(f, display: true)
            self.placing = false
            p.invalidateShadow()
        }
        let cur = p.frame
        // 자리가 바뀌면(옮김, 다른 화면) 크기와 상관없이 바로
        if immediate || !p.isVisible || frame.maxX != cur.maxX || frame.maxY != cur.maxY {
            if frame != cur { setTo(frame) }
        } else if frame.width > cur.width || frame.height > cur.height {
            // 한쪽이라도 커지면: 두 크기 중 큰 쪽(가로·세로 각각)으로 바로 키우고, 애니메이션이 끝난 뒤 맞춘다.
            // 작은 원(100×94) → 입력 상자(414×79)는 넓어지면서 낮아진다. 예전엔 이걸 "줄어듦"으로 보고 0.36초 기다려서,
            // 그동안 작은 창이 새 상자의 오른쪽 끝 100pt만 보여 줬다: 흰 사각형이 번쩍 (2026-11-26, 사용자 화면 사진).
            let grown = rect(max(frame.width, cur.width), max(frame.height, cur.height))
            if grown != cur { setTo(grown) }
            if grown != frame {
                let w = DispatchWorkItem { setTo(frame) }
                shrinkWork = w
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.36, execute: w)
            }
        } else if frame != cur {
            let w = DispatchWorkItem { setTo(frame) }
            shrinkWork = w
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.36, execute: w)
        }
        // 애니메이션 중 바뀐 모양에 그림자를 다시 맞춘다
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak p] in p?.invalidateShadow() }
    }

    /// 역할 상자의 멈추기: 그 역할만 멈춘다
    /// 역할 상자의 버튼: 그 일의 탭을 전용 크롬에서 앞으로 (로그인하기, 탭 열기)
    func requestOpenRole(_ id: String) {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/role/open?task=\(id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id)")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
    }

    /// 바로가기 줄의 "이건 아니야": 바로가기를 멈추고 같은 말을 Aide(메인)가 다시 판단한다
    func requestUndoShortcut() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/shortcut/undo")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
        withAnimation(smooth) { state.shortcut = nil }
        relayout()
    }

    /// "이어서" 칩의 ✕: 다음 말은 지난 물음의 대답이 아니라 새 말
    func requestContinueOff() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/continue/off")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
        withAnimation(smooth) { state.continuing = nil }
        relayout()
    }

    /// 상자의 ✕: 그 일은 안 한다 (/api/role/open?task=close:…)
    func requestCloseRole(_ id: String) { requestOpenRole("close:\(id)") }

    func requestStopRole(_ id: String) {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/stop?task=\(id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id)")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
    }

    /// 다시 켜기 진행 상자의 빨간 중단 버튼 (저장 전까지)
    func requestCancelRestart() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/restart/cancel")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
    }

    func requestStop() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/stop")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
        set(mode: "idle", reply: L.t("멈췄어요.", "Stopped."), tool: "", clear: .all)
    }

    /// 녹화 줄의 끝내기 = 에이드에게 "stop recording"이라고 말하는 것 (팝업 버튼과 같은 길)
    func requestRecStop() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/hear")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": "stop recording"])
        URLSession.shared.dataTask(with: req).resume()
    }

    /// 헬퍼가 직접 바꿀 때 지난 대화 흔적을 얼마나 지울지
    enum Clear {
        case none
        /// 새로 말하기 시작 (말하기 키): 기억 기록은 지우고, 목록은 이미 고른 것만 지운다.
        /// 아직 고르는 중인 목록은 남겨야 "1번"이라고 말하는 동안 보인다.
        case utterance
        /// 멈추기, 시작 안내: 목록과 기억 기록을 모두 지운다
        case all
    }

    /// 헬퍼가 직접 바꾸는 상태 (ui.json이 아닌 길)
    func set(mode: String, heard: String? = nil, reply: String? = nil, tool: String? = nil, clear: Clear = .none) {
        DispatchQueue.main.async { [self] in
            switch clear {
            case .none: break
            case .utterance:
                state.receipt = nil
                if state.list?.selected != nil { state.list = nil }
            case .all:
                state.list = nil
                state.receipt = nil
            }
            setNow(mode: mode, heard: heard, reply: reply, tool: tool)
        }
    }

    /// ui.json 한 덩어리를 반영한다 (데모도 같은 길을 쓴다).
    func apply(_ obj: [String: Any]) {
        guard let mode = obj["mode"] as? String else { return }
        func text(_ v: Any?) -> String? {
            guard let s = (v as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
            return s
        }
        var list: UIList?
        if let l = obj["list"] as? [String: Any], let raw = l["items"] as? [Any] {
            let items = Array(raw.compactMap { text($0) }.prefix(10))
            if !items.isEmpty {
                var sel = (l["selected"] as? NSNumber)?.intValue
                if let i = sel, !(0..<items.count).contains(i) { sel = nil }
                list = UIList(title: text(l["title"]), items: items, selected: sel)
            }
        }
        let pack = text(obj["pack"]), role = text(obj["role"]), receipt = text(obj["receipt"])
        let steps: [WorkStep] = ((obj["steps"] as? [[String: Any]]) ?? []).enumerated().compactMap { i, d in
            guard let t = text(d["text"]) else { return nil }
            return WorkStep(text: t, state: (d["state"] as? String) ?? "run", id: i, icon: (d["icon"] as? String) ?? "")
        }
        if let sp = (obj["speed"] as? NSNumber)?.doubleValue, state.speed != sp { state.speed = sp }
        var rec: RecInfo?
        if let r = obj["rec"] as? [String: Any], let ms = (r["started"] as? NSNumber)?.doubleValue {
            let rs: [WorkStep] = ((r["steps"] as? [[String: Any]]) ?? []).enumerated().compactMap { i, d in
                guard let t = text(d["text"]) else { return nil }
                return WorkStep(text: t, state: "done", id: 500 + i, icon: (d["icon"] as? String) ?? "")
            }
            rec = RecInfo(started: Date(timeIntervalSince1970: ms / 1000), count: (r["count"] as? NSNumber)?.intValue ?? 0, steps: rs)
        }
        let hold = (obj["hold"] as? Bool) ?? false
        let acts: [ActivityItem] = ((obj["activity"] as? [[String: Any]]) ?? []).compactMap { d in
            guard let id = d["id"] as? String, let title = text(d["title"]) else { return nil }
            return ActivityItem(id: id, kind: (d["kind"] as? String) ?? "tool", icon: (d["icon"] as? String) ?? "sf:wrench.and.screwdriver.fill",
                                title: title, count: (d["count"] as? NSNumber)?.intValue ?? 1, details: ((d["details"] as? [Any]) ?? []).compactMap { text($0) },
                                link: text(d["link"]), state: (d["state"] as? String) ?? "done",
                                notes: ((d["notes"] as? [[String: Any]]) ?? []).compactMap { n in
                                    guard let pk = n["pack"] as? String, let ix = (n["index"] as? NSNumber)?.intValue, let tx = n["text"] as? String else { return nil }
                                    return MemNote(pack: pk, index: ix, text: tx, common: (n["role"] as? String) == nil,
                                                   key: n["key"] as? String, title: n["title"] as? String, readonly: (n["readonly"] as? Bool) ?? false)
                                })
        }
        // 서술형 칸의 🎤: talk가 새 시각이면 듣기를 켠다 (5초 넘게 지난 값은 헬퍼를 다시 켰을 때 남은 것이라 무시)
        if let tk = (obj["talk"] as? NSNumber)?.doubleValue, tk != lastTalk {
            let fresh = lastTalk != 0 || Date().timeIntervalSince1970 * 1000 - tk < 5000
            lastTalk = tk
            if fresh { DispatchQueue.main.async { if !fnDown { self.toggleTalk() } } }
        }
        let tAt = (obj["turnAt"] as? NSNumber)?.doubleValue ?? 0
        let heard = obj["heard"] as? String, reply = obj["reply"] as? String, tool = obj["tool"] as? String
        let said = (obj["said"] as? NSNumber)?.intValue, sayTo = (obj["sayTo"] as? NSNumber)?.intValue
        let sayMs = (obj["sayMs"] as? NSNumber)?.doubleValue
        let sayAt = (obj["sayAt"] as? NSNumber)?.doubleValue
        let ears = (obj["ears"] as? String) == "cc"
        let sayBy = obj["sayBy"] as? String
        let roleItems: [RoleItem] = ((obj["roles"] as? [[String: Any]]) ?? []).compactMap { d in
            guard let id = d["id"] as? String else { return nil }
            let steps: [ActivityItem] = ((d["steps"] as? [[String: Any]]) ?? []).compactMap { x in
                guard let sid = x["id"] as? String, let t = x["title"] as? String else { return nil }
                return ActivityItem(id: "\(id)/\(sid)", kind: (x["kind"] as? String) ?? "tool", icon: (x["icon"] as? String) ?? "sf:wrench.and.screwdriver.fill",
                                    title: t, count: (x["count"] as? NSNumber)?.intValue ?? 1, details: ((x["details"] as? [Any]) ?? []).map { "\($0)" },
                                    link: x["link"] as? String, state: (x["state"] as? String) ?? "done")
            }
            var item = RoleItem(id: id, pack: (d["pack"] as? String) ?? "", role: (d["role"] as? String) ?? "Aide", title: (d["title"] as? String) ?? "",
                            state: (d["state"] as? String) ?? "run", steps: steps, reply: (d["reply"] as? String) ?? "", gather: (d["gather"] as? Bool) ?? false,
                            open: d["open"] as? String, model: (d["model"] as? String) ?? "", asks: (d["asks"] as? Bool) ?? false)
            item.context = (d["context"] as? String) ?? ""; item.body = (d["body"] as? String) ?? ""; item.yes = (d["yes"] as? String) ?? ""; item.no = (d["no"] as? String) ?? ""
            item.listening = (d["listening"] as? Bool) ?? false; item.answer = (d["answer"] as? String) ?? ""
            item.takenBy = (d["takenBy"] as? [String]) ?? []; item.skipped = (d["skipped"] as? Bool) ?? false; item.stale = (d["stale"] as? Bool) ?? false
            item.unheard = (d["unheard"] as? Bool) ?? false
            let hear = d["hear"] as? [String: Any]
            item.hearKey = (hear?["key"] as? String) ?? ""; item.hearTour = (hear?["tour"] as? Bool) ?? false
            return item
        }
        let offerItems: [RoleOffer] = ((obj["offers"] as? [[String: Any]]) ?? []).compactMap { d in
            guard let t = d["task"] as? String, let l = d["label"] as? String, !l.isEmpty else { return nil }
            return RoleOffer(task: t, label: l, role: (d["role"] as? String) ?? "")
        }
        let inboxItem: InboxInfo? = (obj["inbox"] as? [String: Any]).flatMap { d in
            let n = (d["count"] as? NSNumber)?.intValue ?? 0
            let items = ((d["items"] as? [[String: Any]]) ?? []).map { InboxInfo.Item(id: ($0["id"] as? String) ?? "", who: ($0["who"] as? String) ?? "", title: ($0["title"] as? String) ?? "", tour: ($0["tour"] as? Bool) ?? false) }
            return n > 0 ? InboxInfo(count: n, roles: (d["roles"] as? [String]) ?? [], asked: (d["asked"] as? Bool) ?? false, later: (d["later"] as? Bool) ?? false, items: items, waiting: (d["waiting"] as? Bool) ?? false) : nil
        }
        let resumeItem: ResumeInfo? = (obj["resume"] as? [String: Any]).flatMap { d in
            let n = (d["count"] as? NSNumber)?.intValue ?? 0
            func list(_ v: Any?) -> [ResumeInfo.Item] {
                ((v as? [[String: Any]]) ?? []).map { ResumeInfo.Item(who: ($0["who"] as? String) ?? "", goal: ($0["goal"] as? String) ?? "", why: ($0["why"] as? String) ?? "") }
            }
            let items = list(d["items"]), going = list(d["going"])
            return n > 0 || !going.isEmpty ? ResumeInfo(count: n, items: items, asked: (d["asked"] as? Bool) ?? false, later: (d["later"] as? Bool) ?? false,
                                                         going: going, failed: (d["failed"] as? Bool) ?? false) : nil
        }
        let restartItem: RestartInfo? = (obj["restart"] as? [String: Any]).flatMap { d in
            let steps = ((d["steps"] as? [[String: Any]]) ?? []).map { RestartInfo.Step(key: ($0["key"] as? String) ?? "", text: ($0["text"] as? String) ?? "", state: ($0["state"] as? String) ?? "wait") }
            return steps.isEmpty ? nil : RestartInfo(steps: steps, box: (d["kind"] as? String) == "box", until: (d["until"] as? NSNumber)?.doubleValue, upTo: (d["upTo"] as? Bool) ?? false,
                                                     since: (d["since"] as? NSNumber)?.doubleValue, est: (d["est"] as? NSNumber)?.doubleValue)
        }
        DispatchQueue.main.async { [self] in
            if state.ccEars != ears { state.ccEars = ears }
            if state.restart != restartItem {
                // 단계가 바뀔 때마다 펼쳐 보인다 (작은 원으로 접혀 있어도): 시작됐다는 것, 어디까지 왔는지가 늘 보이게
                let moved = state.restart?.now?.key != restartItem?.now?.key || (restartItem?.over ?? false) != (state.restart?.over ?? false)
                withAnimation(smooth) { state.restart = restartItem }
                if moved && restartItem != nil { state.mini = false; state.compact = false; fadeIn() }
                relayout()
            }
            if state.resume != resumeItem {
                // 켜진 직후는 작은 원이다: 이어 하기 시작하거나 못 이었으면 상자를 편다 (한 번만. 사용자가 닫으면 그대로 둔다)
                let starts = !(resumeItem?.going.isEmpty ?? true) && (state.resume?.going.isEmpty ?? true)
                let lost = (resumeItem?.failed ?? false) && !(state.resume?.failed ?? false)
                withAnimation(smooth) { state.resume = resumeItem }
                if starts || lost { state.mini = false; fadeIn() }
                relayout()
            }
            if state.inbox != inboxItem { withAnimation(smooth) { state.inbox = inboxItem }; relayout() }
            if state.offers != offerItems { withAnimation(smooth) { state.offers = offerItems }; relayout() }
            if state.sayBy != sayBy { state.sayBy = sayBy }
            // 읽는 카드가 펼쳐지고 접힌다: 창 크기도 다시
            let reading = obj["reading"] as? String
            if state.reading != reading { withAnimation(smooth) { state.reading = reading }; relayout() }
            let parked = (obj["parked"] as? NSNumber)?.intValue ?? 0
            if state.parked != parked { withAnimation(smooth) { state.parked = parked }; relayout() }
            openNew(roleItems.map(\.id))
            if state.roles != roleItems {
                // 상자 높이가 바뀌는 변화(물음 · 답)는 창 크기도 다시 잡는다
                let asked = state.roles.map { "\($0.id)|\($0.state)|\($0.answer)|\($0.listening)|\($0.stale)|\($0.unheard)" } != roleItems.map { "\($0.id)|\($0.state)|\($0.answer)|\($0.listening)|\($0.stale)|\($0.unheard)" }
                let marks = { (l: [RoleItem]) in l.map { BoxMark(id: $0.id, asking: $0.state == "ask", listening: $0.listening, hidden: false) } }
                let target = scrollTarget(old: marks(state.roles), new: marks(roleItems))
                withAnimation(smooth) { state.roles = roleItems }
                if asked { relayout() }
                if let target { showBox(target) }
            }
            syncFolds()
            if state.said != said { state.said = said }
            if state.sayTo != sayTo { state.sayTo = sayTo }
            if state.sayMs != sayMs { state.sayMs = sayMs }
            if state.sayAt != sayAt { state.sayAt = sayAt }
            let shot = obj["shot"] as? String
            if state.shot != shot { state.shot = shot }
            // 화면들: 새 장이 오면 그 장을 3초 펼쳐 보여 주고 접는다
            let shotList = ((obj["shots"] as? [Any]) ?? []).compactMap { $0 as? String }
            if shotList != state.shots { setShots(shotList) }
            // 화면 위 클릭: 검은 커서를 그 자리로 (새 시각일 때만)
            if let pt = obj["pointer"] as? [String: Any], let at = (pt["at"] as? NSNumber)?.doubleValue, at != lastPointerAt,
               let x = (pt["x"] as? NSNumber)?.doubleValue, let y = (pt["y"] as? NSNumber)?.doubleValue {
                let fresh = lastPointerAt != 0 || Date().timeIntervalSince1970 * 1000 - at < 3000
                lastPointerAt = at
                if fresh { ScreenPointer.shared.press(x: CGFloat(x), y: CGFloat(y)) }
            }
            let coObj = obj["continuing"] as? [String: Any]
            let co = coObj.map { ContinueMark(text: ($0["text"] as? String) ?? "", at: (($0["at"] as? NSNumber)?.doubleValue) ?? 0) }
            if state.continuing != co { withAnimation(smooth) { state.continuing = co }; relayout() }
            let scObj = obj["shortcut"] as? [String: Any]
            let sc = scObj.map { ShortcutMark(route: ($0["route"] as? String) ?? "", label: ($0["label"] as? String) ?? "", at: (($0["at"] as? NSNumber)?.doubleValue) ?? 0) }
            if state.shortcut != sc { withAnimation(smooth) { state.shortcut = sc }; relayout() }
            KeyHint.shared.want(obj["keyhint"])
            // the first run's opening has the screen to itself: no box until Aide asks the name (src/first-run-card.ts solo)
            let away = (obj["away"] as? Bool) ?? false
            if self.away != away { self.away = away; if away { panel?.orderOut(nil) } else { fadeIn() } }
            let why = text(obj["why"]) ?? ""
            if state.why != why { withAnimation(smooth) { state.why = why }; relayout() }
            let light = (obj["light"] as? String) ?? ""
            if state.light != light { withAnimation(smooth) { state.light = light } }
            let eng = obj["engine"] as? [String: Any]
            let em = (eng?["model"] as? String) ?? "", ecu = (eng?["cu"] as? Bool) ?? false
            if state.engineModel != em || state.engineCU != ecu { withAnimation(smooth) { state.engineModel = em; state.engineCU = ecu }; relayout() }
            let history = (obj["history"] as? NSNumber)?.intValue == 1
            if state.historyAlways != history { withAnimation(smooth) { state.historyAlways = history }; relayout() }
            if state.pack != pack { state.pack = pack }
            if state.role != role { state.role = role }
            if state.list != list {
                let opened = state.list == nil
                state.list = list
                if opened, list != nil { showBox("list") } // "1번"이라고 말하려면 목록이 보여야 한다
            }
            let ask = (obj["ask"] as? [String: Any])?["field"] as? String
            if state.askField != ask { state.askField = ask }
            let picks = (obj["picks"] as? [String]) ?? []
            if state.picks != picks { state.picks = picks }
            let asks = (obj["asks"] as? Bool) ?? false
            if state.asks != asks { state.asks = asks; relayout() }
            if state.receipt != receipt { state.receipt = receipt }
            if state.steps != steps { state.steps = steps }
            if tAt != state.turnAt { state.turnAt = tAt; state.expanded = []; state.activityHidden = false; state.flashGone = []; state.replyOpen = false; state.heardOpen = false; } // 새 말이면 펼침·숨김 초기화 (역할 상자의 히스토리는 그대로)
            // 고치는 중인 메모를 서버의 옛 내용으로 덮지 않도록, 같은 메모 목록이면 화면 쪽을 둔다
            if state.activity != acts {
                let merged = acts.map { a -> ActivityItem in
                    guard let old = state.activity.first(where: { $0.id == a.id }), !old.notes.isEmpty, old.notes.count <= a.notes.count || a.notes.isEmpty else { return a }
                    var b = a; b.notes = old.notes; b.count = old.notes.count; return b
                }
                withAnimation(smooth) { state.activity = merged }
            }
            state.hold = hold
            let recChanged = (state.rec == nil) != (rec == nil)
            if state.rec != rec { state.rec = rec }
            // 듣는 중(키를 누르고 있거나 말하기 모드)에는 서버의 상태로 덮지 않는다: 역할이 뒤에서 일하며 보내는 갱신이
            // 듣는 화면을 "생각 중"으로 바꾸고 말하는 중인 글을 지난 말로 덮었다 (2026-12-03)
            // 뗀 뒤에 늦게 읽힌 "듣는 중"도 버린다: 상자가 다시 듣는 모양이 되며 에이드 상자가 접혔다 펴졌다 (2026-12-07).
            // 데모(controlPath 없음)는 마이크 없이 "듣는 중"을 보인다.
            let lateListening = controlPath != nil && !fnDown && mode == "listening"
            if !(fnDown && mode != "listening") && !lateListening {
                setNow(mode: mode, heard: heard, reply: reply, tool: tool, recChanged: recChanged)
            }
            // 마이크 버튼으로 받아쓴 글: 새 시각이면 입력칸에 넣는다 (5초 넘게 지난 값은 헬퍼를 다시 켰을 때 남은 것이라 무시)
            if let d = obj["dictated"] as? [String: Any], let at = (d["at"] as? NSNumber)?.doubleValue, at != lastDictated {
                let fresh = lastDictated != 0 || Date().timeIntervalSince1970 * 1000 - at < 5000
                lastDictated = at
                if fresh, let text = d["text"] as? String { putDraft(text) }
            }
        }
    }

    /// 상자들이 넘쳐 스크롤하는 중이면 이 상자가 보이게 옮긴다. 마우스가 상자 위에 있으면 옮기지 않는다
    /// (보거나 누르려는 중인 것이 밑에서 움직이면 안 된다).
    private func showBox(_ id: String) {
        // 상자가 생기고 자라는 애니메이션(0.3초)이 끝난 뒤에, 보일 만큼만 옮긴다
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.32) { [weak self] in
            guard let self else { return }
            if let p = self.panel, p.isVisible, p.frame.contains(NSEvent.mouseLocation) { return }
            self.state.spot.show(id)
        }
    }

    private func setNow(mode: String, heard: String?, reply: String?, tool: String?, recChanged: Bool = false) {
        // 말하는 중이 아니고 대답도 다 보여 준 뒤에 녹화가 바뀌면: 시작 → 작은 줄로 띄우기, 끝 → 곧 숨기기
        if mode == "idle", recChanged, state.compact || panel?.isVisible != true {
            hideWork?.cancel()
            state.mode = mode
            if state.rec != nil { state.compact = true; fadeIn(); place() }
            else { let w = DispatchWorkItem { [weak self] in self?.fadeOut() }; hideWork = w; DispatchQueue.main.asyncAfter(deadline: .now() + 2.5, execute: w) }
            return
        }
        hideWork?.cancel()
        // 사용자가 말을 시작했거나 새 말이 보내졌다: 넘겨 보기를 끝낸다 (에이드의 새 말은 SaidLog.add가 끝낸다)
        if mode == "listening" || (heard.map { !$0.isEmpty && $0 != state.heard } ?? false) { state.saidLog.release() }
        state.mode = mode
        if mode == "listening" { if state.talkSince == nil { state.talkSince = Date() } }
        else if state.talkSince != nil { state.talkSince = nil }
        // 보낸 말은 에이드가 일하는 동안 지우지 않는다 (서버가 잠깐 빈 값을 보내면 내 칸이 사라졌다 나타났다)
        if let heard, !(heard.isEmpty && ["thinking", "speaking", "working", "tool"].contains(mode) && !state.heard.isEmpty) { state.heard = heard }
        if let reply { state.reply = reply }
        if let tool { state.tool = tool }
        if mode == "idle" || mode == "listening" { if tool == nil { state.tool = "" } }
        if mode == "idle" {
            // 저절로 사라지지 않는다 (2026-12-03, 이유: "지원할까요?" 뒤 몇 초 만에 꺼졌다). 닫기는 X나 esc로.
            if panel?.isVisible == true { place() }
        } else {
            state.compact = false
            state.mini = false
            fadeIn()
            place()
        }
    }

    func hideNow() {
        DispatchQueue.main.async { [self] in
            hideWork?.cancel()
            fadeOut()
        }
    }

    func setLevel(_ level: Double) {
        DispatchQueue.main.async { self.state.level = self.state.level * 0.6 + level * 0.4 }
    }

    private func pollControl() {
        guard let path = controlPath,
              let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              let mtime = attrs[.modificationDate] as? Date, mtime > controlStamp,
              let data = FileManager.default.contents(atPath: path),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["mode"] is String
        else { return }
        controlStamp = mtime
        apply(obj)
    }
}


/// Aide 상자 안의 끝난 일 한 줄: "답 기다림 · 보고 N개". 보고는 카드 한 곳에만 보이고 거기에 "지금 듣기 · 넘기기"가 있다
/// (2026-12-09, 상자 목록과 카드에 두 번 보이던 것).
struct InboxBar: View {
    let inbox: InboxInfo?
    var waiting: [String] = []   // 답을 기다리는 역할 이름
    var pack: String? = nil
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "tray.full.fill").font(.system(size: 10, weight: .semibold)).foregroundColor(ink.opacity(0.55))
            Text(title).font(.system(size: 12, weight: .medium)).foregroundColor(ink.opacity(0.8))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 9).fill(ink.opacity(0.05)))
    }
    private var title: String {
        var parts: [String] = []
        if !waiting.isEmpty { parts.append(L.t("답 기다림: \(waiting.joined(separator: ", "))", "Waiting for you: \(waiting.joined(separator: ", "))")) }
        else if inbox?.waiting == true { parts.append(L.t("답 기다리는 중", "Waiting for your answer")) }
        if let inbox { parts.append(L.t("끝난 일 보고 \(inbox.count)개", inbox.count == 1 ? "1 report" : "\(inbox.count) reports")) }
        return parts.joined(separator: " · ")
    }
}

/// "이어 하는 중 · 작업 이름" (src/resume.ts view.going). 하나면 그 한 줄(두 줄까지), 여럿이면 개수 아래에 한 줄에 하나씩.
/// 다시 켜는 단계 상자 (D59). 끝난 단계는 체크, 지금 단계는 굵게 + 남은 초(알면) + 막대, 남은 단계는 흐리게.
struct RestartBox: View {
    let info: RestartInfo
    private let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(info.box ? (info.over ? L.t("상자 다시 띄우기 끝", "Box restart done") : L.t("상자 다시 띄우기", "Restarting the box"))
                    : (info.over ? L.t("다시 켜기 끝", "Restart done") : L.t("에이드 다시 켜기", "Restarting Aide")))
                .font(.system(size: 11, weight: .bold)).foregroundColor(ink.opacity(0.5))
            ForEach(Array(info.steps.enumerated()), id: \.offset) { _, st in
                HStack(alignment: .center, spacing: 7) {
                    Image(systemName: st.state == "done" ? "checkmark.circle.fill" : st.state == "now" ? "circle.dotted" : "circle")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(ink.opacity(st.state == "wait" ? 0.25 : 0.85))
                        .frame(width: 14)
                    Text(st.text)
                        .font(.system(size: 12.5, weight: st.state == "now" ? .bold : .medium))
                        .foregroundColor(ink.opacity(st.state == "wait" ? 0.4 : st.state == "done" ? 0.6 : 0.92))
                        .lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 4)
                    if st.state == "now" { left }
                }
                if st.state == "now" && (st.key != "drain" || info.est != nil) { // 역할 마무리는 지난번에 잰 시간이 있을 때만 막대(없으면 "역할 N개 중 M개 끝"과 최대 초가 진행을 보인다)
                    RestartBar(info: info).padding(.leading, 21).padding(.top, 1)
                }
            }
            // 다시 켜는 동안의 말: 켜지기 전까지는 받아 두고, 꺼진 몇 초에는 들을 수 없다 (D73)
            if !info.box && info.blocking {
                Text(info.now?.key == "off" ? L.t("켜지는 중이에요. 잠시 뒤에 말해 주세요", "Starting. Please talk in a moment")
                                            : L.t("말은 받아 뒀다가 켜진 뒤에 처리해요", "What you say is kept for after the restart"))
                    .font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.55))
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 2)
            }
            if info.cancelable {
                Button(action: { Overlay.shared.requestCancelRestart() }) {
                    Text(L.t("중단", "Cancel"))
                        .font(.system(size: 12, weight: .bold)).foregroundColor(.white)
                        .frame(maxWidth: .infinity).padding(.vertical, 5)
                        .background(Capsule().fill(Color(red: 0.84, green: 0.18, blue: 0.16)))
                        .contentShape(Capsule())
                }.buttonStyle(.plain).padding(.top, 3).help(L.t("다시 켜기를 그만둬요", "Call off the restart"))
            }
        }
        .padding(12)
        .frame(width: boxWidth, alignment: .leading)
        .background(shape.fill(silverFill))
        .cardProbe("restart")
        .overlay(shape.strokeBorder(ink.opacity(0.18), lineWidth: 1).allowsHitTesting(false))
        .shadow(color: ink.opacity(0.18), radius: 12, y: 5)
    }
    /// 남은 초: 끝 시각을 알 때만 (until, 또는 지난번에 잰 시간으로 본 est). 1초마다 다시 센다
    @ViewBuilder private var left: some View {
        if let end = info.until ?? info.est {
            TimelineView(.periodic(from: Date(), by: 1)) { ctx in
                let sec = Int(ceil(max(0, end / 1000 - ctx.date.timeIntervalSince1970)))
                Text(info.until == nil ? L.t("약 \(sec)초", "~\(sec)s") : info.upTo ? L.t("최대 \(sec)초", "up to \(sec)s") : L.t("\(sec)초", "\(sec)s"))
                    .font(.system(size: 12, weight: .bold).monospacedDigit()).foregroundColor(ink.opacity(0.75))
            }
        }
    }
}

/// 막대: 끝 시각을 알면 그만큼 차고(95%에서 멈춰 기다린다), 모르면 짧은 먹이 좌우로 오간다
struct RestartBar: View {
    let info: RestartInfo
    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 20)) { ctx in
            GeometryReader { g in
                let w = g.size.width
                let now = ctx.date.timeIntervalSince1970 * 1000
                ZStack(alignment: .leading) {
                    Capsule().fill(ink.opacity(0.08))
                    if let a = info.since ?? (info.until != nil ? info.until! - 3000 : nil), let b = info.est ?? info.until, b > a {
                        Capsule().fill(ink.opacity(0.8)).frame(width: max(4, w * CGFloat(min(0.95, max(0, (now - a) / (b - a))))))
                    } else {
                        let t = (now / 1400).truncatingRemainder(dividingBy: 2)
                        let x = t < 1 ? t : 2 - t
                        Capsule().fill(ink.opacity(0.7)).frame(width: w * 0.28).offset(x: CGFloat(x) * w * 0.72)
                    }
                }
            }
        }
        .frame(height: 4)
    }
}

struct ResumingLines: View {
    let going: [ResumeInfo.Item]
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if going.count == 1, let g = going.first {
                (Text(L.t("이어 하는 중 · ", "Picking up · ")).fontWeight(.bold) + Text(g.goal))
                    .font(.system(size: 12, weight: .medium)).foregroundColor(ink.opacity(0.8))
                    .lineLimit(2).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
                    .help("\(roleName(g.who)) · \(g.goal)")
            } else {
                Text(L.t("이어 하는 중 · \(going.count)개", "Picking up · \(going.count)")).font(.system(size: 12, weight: .bold)).foregroundColor(ink.opacity(0.8))
                ForEach(Array(going.enumerated()), id: \.offset) { _, g in
                    (Text(roleName(g.who)).fontWeight(.bold) + Text("  " + g.goal))
                        .font(.system(size: 11.5, weight: .medium)).foregroundColor(ink.opacity(0.7))
                        .lineLimit(1).truncationMode(.tail)
                        .help(g.goal)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Aide 상자 안의 끊긴 일 줄. 2026-12-06, 이유: 무엇이 끊겼는지가 중요한데 일곱 글자에서 잘렸다.
/// 그래서 "끊긴 일 N개" 아래에 한 줄에 하나씩 "역할 · 목표"를 전체 너비로 두고(두 줄까지), 버튼 둘은 그 아래 오른쪽에.
struct ResumeBar: View {
    let resume: ResumeInfo
    @ObservedObject var s: OverlayState
    private var open: Bool { s.textOpen.contains("resume") }
    private var shown: Int { open ? resume.items.count : 3 }
    private var folds: Bool { resume.items.count > 3 || resume.items.contains { lineCount("\(roleName($0.who))  \($0.goal)", size: 12, weight: .medium, width: boxWidth - 24 - 20 - 17) > 2 } }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !resume.going.isEmpty {
                HStack(spacing: 8) {
                    EnsoView(mode: "working", size: 22)
                    ResumingLines(going: resume.going)
                }
                .padding(.horizontal, 10).padding(.vertical, 7)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 9).fill(ink.opacity(0.05)))
            }
            if !resume.items.isEmpty { cut }
        }
    }
    private var cut: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.clockwise.circle.fill").font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink.opacity(0.55))
                Text(resume.failed ? L.t("이어 하지 못한 일 \(resume.count)개", resume.count == 1 ? "1 not picked up" : "\(resume.count) not picked up")
                                   : L.t("끊긴 일 \(resume.count)개", resume.count == 1 ? "1 cut off" : "\(resume.count) cut off"))
                    .font(.system(size: 12, weight: .bold)).foregroundColor(ink.opacity(0.8))
            }
            ForEach(Array(resume.items.prefix(shown).enumerated()), id: \.offset) { _, i in
                (Text(roleName(i.who)).fontWeight(.bold) + Text("  " + i.goal))
                    .font(.system(size: 12, weight: .medium)).foregroundColor(ink.opacity(0.78))
                    .lineLimit(open ? nil : 2).truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 17)
                    .help(i.why.isEmpty ? i.goal : "\(i.goal) · \(i.why)")
            }
            if resume.items.count > shown {
                Text(L.t("외 \(resume.items.count - shown)개", "+\(resume.items.count - shown) more"))
                    .font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.5)).padding(.leading, 17)
            }
            if folds {
                Button(action: { withAnimation(smooth) { if open { s.textOpen.remove("resume") } else { s.textOpen.insert("resume") } }; Overlay.shared.relayout() }) {
                    Text(open ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink.opacity(0.5))
                }.buttonStyle(.plain).padding(.leading, 17)
            }
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                Button(action: { Overlay.shared.requestOpenRole("resume:go") }) {
                    Text(L.t("이어서 하기", "Resume")).font(.system(size: 11.5, weight: .semibold)).foregroundColor(paper).fixedSize()
                        .padding(.horizontal, 11).padding(.vertical, 5)
                        .background(Capsule().fill(ink))
                }.buttonStyle(.plain).help(L.t("끊긴 데서 이어서 해요", "Pick up where it stopped"))
                Button(action: { Overlay.shared.requestOpenRole("resume:drop") }) {
                    Text(L.t("그만두기", "Drop")).font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink).fixedSize()
                        .padding(.horizontal, 11).padding(.vertical, 5)
                        .overlay(Capsule().strokeBorder(ink.opacity(0.35), lineWidth: 1))
                }.buttonStyle(.plain).help(L.t("이어서 하지 않아요. 다시 묻지 않아요", "Leave it; I won't ask again"))
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 9).fill(ink.opacity(0.05)))
    }
}

/// Aide 상자 안의 역할 버튼. 누르면 그 역할을 이어 부른다.
/// 2026-12-06, 이유: 눈 아이콘 + "PM · 이름." 은 뜻이 전해지지 않음 → 아이콘 없이, 누가 무엇을 하는지 말로 ("Designer가 바꾼 곳 보여 주기").
struct OfferButtons: View {
    let offers: [RoleOffer]
    var pack: String? = nil
    /// 버튼 글
    static func text(_ o: RoleOffer) -> String {
        guard !o.role.isEmpty else { return o.label }
        let who = roleName(o.role)
        let ga = who.uppercased() == "PM" ? "\(who)이" : "\(who)가"
        return L.t("\(ga) 이어서 하기: \(o.label)", "\(who) goes on: \(o.label)")
    }
    var body: some View {
        // 한 줄에 다 들어가면 한 줄, 아니면 한 줄에 하나씩 (글이 잘려 "PM이 이어서…"가 되지 않게)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { buttons; Spacer(minLength: 0) }
            VStack(alignment: .leading, spacing: 5) { buttons }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    @ViewBuilder private var buttons: some View {
        ForEach(offers) { o in
            Button(action: { Overlay.shared.requestOpenRole(o.task) }) {
                HStack(spacing: 5) {
                    if !o.role.isEmpty && Gat.key(o.role) != "pm" { Circle().fill(soulColor(o.role)).frame(width: 7, height: 7) }
                    Text(Self.text(o)).font(.system(size: 11.5, weight: .semibold)).lineLimit(1).fixedSize()
                }
                .foregroundColor(paper)
                .padding(.horizontal, 11).padding(.vertical, 5)
                .background(Capsule().fill(ink))
            }.buttonStyle(.plain).help(L.t("누르면 \(roleName(o.role))이(가) 이어서 해요", "\(o.role) goes on"))
        }
    }
}

/// 작업 보드의 확인 필요 수 (2026-12-09, aide 10.51): 사람이 답하거나 확인할 일. 누르면 커맨드 센터 작업 보드가 열린다.
/// 검정 바탕은 '나를 기다리는 것'의 색이다 (ink).
struct MyTurnPill: View {
    let n: Int
    var small = false
    var body: some View {
        Button(action: { Overlay.shared.openBoard() }) {
            Text(small ? "\(n)" : L.t("확인 필요 \(n)", "\(n) to review"))
                .font(.system(size: small ? 9.5 : 10, weight: .semibold))
                .foregroundColor(paper)
                .padding(.horizontal, small ? 5 : 7).frame(minWidth: small ? 16 : nil, minHeight: small ? 16 : 18)
                .background(Capsule().fill(ink))
                .overlay(Capsule().stroke(paper, lineWidth: 1))
                .shadow(color: ink.opacity(0.18), radius: 2, y: 1)
        }
        .buttonStyle(.plain)
        .help(L.t("확인 필요 \(n): 답하거나 확인할 일 · 누르면 작업 보드", "\(n) to review · opens the work board"))
    }
}
