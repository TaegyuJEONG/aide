// Small window at the top right: a rippling circle + captions (the transcribed words, the coworker's answer).
// States: listening (responds to voice volume) / thinking (transcribing, thinking) / working·tool (working) / speaking (answering) / idle (hidden)
// The coworker (node) writes the state to a JSON file, and the helper reads it every 0.1 seconds and applies it.
//   {mode, heard, tool, reply, pack?, role?, list?: {title?, items: [String], selected?}, receipt?, steps?: [{text, state}],
//    rec?: {started(ms), count, steps: [{text, icon}]}}   rec: a skill is being recorded. While present, the box stays as a small record line
//   - heard/reply/tool: if absent, the previous value is kept (as before)
//   - pack/role/list/receipt: hidden if absent, null, or ""
//   - list.selected: a 0-based index into items (items[0] is shown as "1" on screen). Ignored if out of range
//   - list.items: at most 10 are shown
import AppKit
import SwiftUI

// Language of on-screen text: English if VS_LOCALE starts with en, English if it is absent, otherwise Korean
enum L {
    static let en = (ProcessInfo.processInfo.environment["VS_LOCALE"] ?? "en-US").lowercased().hasPrefix("en")
    static func t(_ ko: String, _ en: String) -> String { L.en ? en : ko }
}

// One step of a job running in the background (e.g. a deployment). state: run · done · fail
/// One line of the activity box: a tool or memory that was used. Identical ones are grouped and count goes up; expanding shows details (address, path, preview).
/// One role box: one working role (subagent). If the same role takes on two jobs, there are two boxes (id = Claude Code's task number).
struct RoleItem: Equatable, Identifiable {
    var id: String
    var pack: String
    var role: String
    var title: String
    var state: String      // run · done · fail · ask (ended with a question and is waiting for an answer)
    var steps: [ActivityItem]
    var reply: String      // What that role said (if reported separately it is read aloud, if reported in a batch it remains only as text)
    var gather: Bool       // Aide answers together with other roles
    var open: String? = nil // Button text inside the box (Log in, Open tab): pressing it brings that job's tab to the front (/api/role/open)
    var model: String = ""  // The model used by that role's session (Sonnet · Opus · Haiku): shown like the badge on the Aide box
    var asks = false        // The final report asks or requests something of the user: do not collapse it
    // Box that ended with a question (2026-12-07, src/asks.ts): explanation of the situation, two answer buttons, whether it is the question just read out, the answer, who took it over
    var context = ""
    var body = ""           // The full report text above the question: visible when expanded
    var yes = ""
    var no = ""
    var listening = false   // Aide just read this question: an answer by voice goes here
    var answer = ""
    var takenBy: [String] = []
    var skipped = false
    var stale = false       // Unanswered question from a past session: will soon be moved to the archive (src/box-tidy.ts)
    var unheard = false     // The final report has not been heard yet (2026-12-07, src/inbox.ts): not counted as finished, shown as "Report waiting"
    var hearKey = ""        // The queue line of that report: the card gets "Listen now · Skip"
    var hearTour = false    // A report with a walkthrough that passed the check: "Walkthrough · Explain by voice"
    var waiting: Bool { state == "ask" && answer.isEmpty }
    /// A played card of the first run (src/first-run-card.ts exampleCards): it shows its tools and its report line
    var isExample: Bool { id.hasPrefix("example-") }
    /// A box with no role or project (Aide itself, such as the thinking agent aide-self:think). Shown on screen as "PM at Aide"
    /// (2026-12-07, the user). The internal name (role "Aide", no pack) is left as is.
    var isSelf: Bool { role == "Aide" && pack.isEmpty }
    var shownRole: String { isSelf ? "PM" : roleName(role) }
    var shownPack: String { isSelf ? "Aide" : pack }
    /// The name used in the overview: the thinking agent is "Pondering"
    var askName: String { role == "Aide" && ["고민", "되물음", "Thinking", "Follow-up"].contains { title.hasPrefix($0) } ? L.t("고민", "Thinking") : shownRole }
    /// The one line left on the box after answering
    var answeredLine: String {
        if answer.isEmpty { return "" }
        if skipped { return L.t("답: \(answer) · 건너뜀", "Answer: \(answer) · skipped") }
        if takenBy.isEmpty { return L.t("답: \(answer)", "Answer: \(answer)") }
        let who = takenBy.map(roleName).joined(separator: ", ")
        let ga = who.uppercased().hasSuffix("PM") ? "이" : "가"
        return L.t("답: \(answer) → \(who)\(ga) 이어서", "Answer: \(answer) → \(who) takes it")
    }
}

/// Buttons of an unheard report (2026-12-09, tidying up piling cards: a report is shown in only one place, the card). src/inbox.ts press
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

/// Window buttons (collapse · close): squares with a white background, a border and a shadow. Shaped differently from the round chips (indicators), and turn black on hover
struct WindowButton: View {
    let symbol: String
    let help: String
    var text: String? = nil // a word instead of the symbol (ESC): same height and look, wider
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 5, style: .continuous)
        Button(action: action) {
            Group { if let text { Text(text) } else { Image(systemName: symbol) } }
                .font(.system(size: 8.5, weight: .bold)).foregroundColor(hover ? .white : ink.opacity(0.8))
                .frame(width: text == nil ? 19 : 34, height: 18)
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
    /// Only the box that clips does clipping. Doing "no clipping" with a very large shape made the picture faintly different (compared by pixels)
    @ViewBuilder fileprivate func clipped<S: Shape>(to shape: S, if on: Bool) -> some View {
        if on { clipShape(shape) } else { self }
    }
}

/// One line of a collapsed role box (2026-12-07, the user): status · role · assigned job · close. Pressing the line expands it again.
/// Draws only the inside of the box: background · border · shadow are drawn by roleBox, the same as for an open box (putting them here too would double them)
struct FoldedRoleRow: View {
    let r: RoleItem
    let open: () -> Void
    /// The current step if working, "Report waiting" if the report is unheard, otherwise the assigned job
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

/// A button attached to Aide's own answer (knowledge map): it is on the Aide box. Pressing it calls /api/role/open?task=… (openTask in cc/main.ts).
/// A role's answer buttons are on that role's box (2026-12-07).
struct RoleOffer: Equatable, Identifiable {
    var task: String
    var label: String
    var role: String
    var id: String { task }
}

/// The queue of finished-job reports (2026-12-06, src/inbox.ts): a report from a role that finishes during a conversation is not spoken right away and waits here.
/// On each line, "Listen now" reads that report first, and "Skip" removes it without reading (/api/role/open?task=inbox:now:<id> · inbox:skip:<id>).
struct InboxInfo: Equatable {
    /// tour: a report with a walkthrough script that passed the check (src/show.ts reportKind "ready"). The line has two buttons, "Walkthrough · Explain by voice"
    struct Item: Equatable, Identifiable { var id: String; var who: String; var title: String; var tour: Bool = false }
    var count: Int
    var roles: [String]
    var asked: Bool
    var later: Bool
    var items: [Item]
    /// A spoken question or suggestion is waiting for an answer, so the reports in the list are not being asked about (2026-12-09, src/inbox.ts waiting)
    var waiting: Bool = false
}

/// Jobs cut off last time (2026-12-06, src/resume.ts): found when Aide starts (restart, token limit, interruption of a separately running collection).
/// "Resume" calls that role again to continue, and "Drop" does not ask again (/api/role/open?task=resume:go · resume:drop).
struct ResumeInfo: Equatable {
    struct Item: Equatable { var who: String; var goal: String; var why: String }
    var count: Int
    var items: [Item]
    var asked: Bool
    var later: Bool
    var going: [Item] = []   // Being handed off to continue now: removed once that role's box appears (2026-12-08)
    var failed = false       // All of the items are jobs that could not be resumed
}

/// Restart stages (2026-12-09, D59, src/restart-view.ts): roles wrap up → 3 seconds once it is quiet → save and shut down → starting up → started → hand off the cut-off jobs to continue.
/// until: the time the current stage ends (the remaining seconds are counted), since·est: the start of the bar's fill and the expected end (without est, the bar only moves).
struct RestartInfo: Equatable {
    struct Step: Equatable { var key: String; var text: String; var state: String }
    var steps: [Step]
    var box = false          // Only brings the box up again (the title is different)
    var until: Double?
    var upTo = false
    var since: Double?
    var est: Double?
    var now: Step? { steps.first { $0.state == "now" } }
    var over: Bool { !steps.isEmpty && steps.allSatisfy { $0.state == "done" } }
    /// Until the new Aide comes up: the other boxes are dimmed and blocked (D73)
    var blocking: Bool { ["build", "drain", "quiet", "save", "off"].contains(now?.key ?? "") }
    /// Can be aborted only before saving
    var cancelable: Bool { ["build", "drain", "quiet"].contains(now?.key ?? "") }
}

extension View {
    /// Other boxes during a restart: dimmed and not clickable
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
    var notes: [MemNote] = []   // Memory: all the notes that were the basis of the judgment (edited right there)
}

/// One note line in a pack. index is its position in the memories array of the pack file (used when editing).
struct MemNote: Equatable, Identifiable {
    var pack: String
    var index: Int
    var text: String
    var common: Bool          // A note common to the pack, not specific to a role
    var key: String? = nil    // An applicant.json entry ("facts.relocation") or a résumé fragment
    var title: String? = nil  // Short title of the basis for the judgment (relocation). Pressing it expands the content
    var readonly = false      // Résumé fragment: view only
    var id: String { key.map { "\(pack)#\($0)" } ?? "\(pack)#\(index)" }
}

struct WorkStep: Equatable, Identifiable {
    var text: String
    var state: String
    var id: Int
    var icon: String = ""   // http(s) address · file path · "sf:name"
}

// A skill is being recorded (recorder.ts). Only the last few steps are shown.
struct RecInfo: Equatable {
    var started: Date
    var count: Int
    var steps: [WorkStep]
}

struct UIList: Equatable {
    var title: String?
    var items: [String]
    var selected: Int?   // 0-based number within items
}

final class OverlayState: ObservableObject {
    @Published var mode = "idle"
    @Published var level: Double = 0      // 0...1 mic level
    @Published var roles: [RoleItem] = []   // One box for each working role
    @Published var offers: [RoleOffer] = []  // Buttons for a role report (inside the Aide box)
    @Published var inbox: InboxInfo?         // Pending report on finished work (listen now · later)
    @Published var resume: ResumeInfo?       // Work cut off last time (continue · drop)
    @Published var restart: RestartInfo?     // Stage while restarting (D59)
    @Published var myTurn: Int = 0           // Number of items needing review on the command center task board (2026-12-09, every 20 seconds)
    @Published var room: CGFloat = 0             // Height the box window can use (from the window's top edge to the bottom of the screen). 0 means not yet known
    let spot = ScrollSpot()                      // Scroll position of the boxes below Aide
    // Expanded and collapsed states persist even when the box app is restarted (2026-12-09, reason: a card that had been open was collapsed): written down on every change,
    // and restored when the box list first arrives after a restart (Overlay.syncFolds)
    @Published var minimized: [String: String] = [:] { didSet { UserDefaults.standard.set(minimized, forKey: "aide.box.minimized") } } // Boxes collapsed to one line with "–": id → state at the time of collapsing (if the state changes, e.g. it starts asking, expand it again)
    @Published var reading: String?              // Box of the report currently being read aloud
    @Published var userOpen: Set<String> = [] { didSet { UserDefaults.standard.set(Array(userOpen), forKey: "aide.box.userOpen") } } // Box the user expanded by clicking the collapsed line
    /** Expanded and collapsed states written down by the previous box app: restored once, when the box list first arrives */
    var keptFolds: (open: Set<String>, minimized: [String: String])? = (
        Set((UserDefaults.standard.array(forKey: "aide.box.userOpen") as? [String]) ?? []),
        (UserDefaults.standard.dictionary(forKey: "aide.box.minimized") as? [String: String]) ?? [:])
    @Published var parked = 0                    // Number of questions moved to the command center after going unanswered for a long time (src/box-tidy.ts)
    @Published var foldedRoleTools: Set<String> = [] // Role boxes with the tool lines collapsed (title line only)
    @Published var sayBy: String?           // Who is speaking now: the role box's id, or Aide if none
    @Published var ccEars = false         // Claude Code listens for dictation (this app's mic is for the bar · captions · backup)
    @Published var talkByClick = false    // This listening session was started with the mic button: when it ends, don't send; put it in the input field as text
    @Published var talkSince: Date?       // Time talk mode was turned on (has a value only while listening: the box shows the elapsed time)
    @Published var heard = ""             // Dictated words
    @Published var reply = "" { didSet { saidLog.add(reply) } } // Aide's answer (full text: shown all at once)
    // Things said earlier and the position while paging through them (Said.swift). What was said remains even when the box app is restarted
    @Published var saidLog = SaidLog((UserDefaults.standard.array(forKey: "aide.box.said") as? [String]) ?? []) {
        didSet { if saidLog.items != oldValue.items { UserDefaults.standard.set(saidLog.items, forKey: "aide.box.said") } } }
    @Published var said: Int?             // Where the sentence being spoken now starts (within reply, in UTF-16 units). If absent, follow by speed only, as before
    @Published var sayTo: Int?            // Where the sentence being spoken now ends
    @Published var sayMs: Double?         // How long the speech for the current sentence lasts (ms). If present, captions follow along in time with it
    @Published var sayAt: Double?         // Time the audio for the current sentence starts (epoch ms). The text reaches the box before this
    @Published var tool = ""              // Tool in use now (e.g. "Opening browser")
    @Published var pack: String?          // Current project pack (e.g. "Acme")
    @Published var role: String?          // Current role (e.g. "PM")
    @Published var list: UIList?          // List that drops down when there is something to choose
    @Published var asks = false            // Aide's text is waiting for an answer (src/ask-buttons.ts boxButtons)
    @Published var picks: [String] = []   // Names of that question's answer buttons: yes · no, two options, or none for an open question (only answering directly)
    @Published var receipt: String?       // One line recording that memory was used
    @Published var steps: [WorkStep] = [] // Steps of work running in the background
    @Published var rec: RecInfo?          // Recording a skill
    @Published var compact = false        // State where only the recording line is left after speech ends
    @Published var escCard = false        // First run, "press Escape": the card is black and sits under the Mac's notifications
    @Published var mini = false           // Idle: just the brushstroke circle + pencil
    @Published var speed: Double = 1.0    // Speech speed (playback speed button)
    @Published var writing = false        // The writing box is open
    @Published var draft = ""             // Text being written
    @Published var focusTick = 0          // When this changes, put the cursor in the input field
    @Published var shot: String?          // Screen Aide saw for this utterance (screenshot file path)
    @Published var shotImage: NSImage?
    @Published var shotKeep = false              // Shown open and not folded by itself (first run, the black fish step)
    @Published var shots: [String] = []          // Screens seen during this utterance (grows when the screen changes and is captured again)
    @Published var shotImages: [String: NSImage] = [:]
    @Published var shotIndex = 0                 // Page being viewed now
    @Published var shotOpen = false              // Expanded: for a new screen, expands for 3 seconds and collapses on its own
    @Published var engineModel = ""              // Model thinking now (Haiku · Sonnet · Opus)
    @Published var engineCU = false              // Computer use on
    @Published var shortcut: ShortcutMark?       // Speech the code sent directly without a model judgment (shortcuts · skills): marker + "not this"
    @Published var continuing: ContinueMark?     // Aide's last question that this utterance will pick up from (✕ starts fresh)
    @Published var replyOpen = false             // Expand an answer that has finished being spoken (it is large only while speaking, and shrinks to two lines when done)
    @Published var heardOpen = false             // Expand my collapsed words (my words are shown once and then collapse to one line)
    @Published var notice: String?        // Notice shown briefly above the input line (e.g. Nothing was entered)
    @Published var why = ""                      // first run: one short reason under what Aide does now ("" hides it)
    @Published var light = ""                    // first run guide: the lit part of Aide's card ("mine", "now", "arrow"; "" none)
    @Published var activity: [ActivityItem] = [] // Tools and memory used during this utterance
    @Published var expanded: Set<String> = []    // Expanded activity line
    @Published var usageOpen = false             // The Claude Code usage section is expanded (ClaudeUsage.swift)
    @Published var usage: [UsageRow]?            // Last limits read (shown first when expanded again, then read anew)
    @Published var usageAt: Date?
    @Published var usageLoading = false
    @Published var historyAlways = false         // Setting "Always show history" (off by default: tool lines are hidden)
    @Published var textOpen: Set<String> = []    // Where long text was opened with "Expand" (role box id, "resume")
    @Published var activityHidden = false        // Hidden with ✕ for the rest of this utterance
    @Published var flashGone: Set<String> = []
    @Published var askField: String?             // Application form field Aide asked about: the next thing written becomes the answer for that field   // Tool lines that finished and disappeared (a tool shows up briefly, then disappears)
    var turnAt: Double = 0                       // Time of this utterance (the key for finding that conversation in the command center)
    var hold = false                      // Waiting for an answer (e.g. Should I save the recorded skill?): don't hide even when speech ends
}

// Aide is black, white and silver (2026-12-07, reason: black-and-white tone, with white close to silver).
// A role box's border is the project color (packColor), while the role name and gat (traditional Korean hat) are the role color (soulColor): the two are different things (2026-12-07 user).
// State is told apart not by color but by thickness, shade and shape (BoxEdge, roleStatus).
let ink = Color(white: 0.09)                                  // Black: text, things to press, things waiting for me
let paper = Color(red: 0.953, green: 0.956, blue: 0.964)      // Silvery white
/// Box background: almost white at the top, turning silver toward the bottom
let silverFill = LinearGradient(colors: [Color(red: 0.982, green: 0.984, blue: 0.990), Color(red: 0.916, green: 0.922, blue: 0.936)],
                                startPoint: .top, endPoint: .bottom)
/// Silver rim: bright at the top where the light hits, dark at the bottom
private func silverEdge(_ dark: Double) -> LinearGradient {
    LinearGradient(colors: [Color(white: min(0.97, dark + 0.2)), Color(red: dark - 0.01, green: dark, blue: dark + 0.025), Color(white: min(0.95, dark + 0.12))],
                   startPoint: .topLeading, endPoint: .bottomTrailing)
}
/// Box border = state. plain: my box · memo / aide: Aide / run: working / done: finished / unheard: report pending
/// ask: waiting for an answer (black line) / live: listening now (thick black line) / fail: stopped · failed (broken black line)
/// aideLive: now listening to the question of a thought box with no project (same silver as the Aide box, only thicker)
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
/// Stop: a white square inside a black circle (the shape is the meaning)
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
private let slotSpring = Animation.spring(response: 0.55, dampingFraction: 0.72) // Plugging in a pack and putting on a hat: slow enough for the viewer to follow

/// Role name shown on screen. Internal names (events, memory, command center records) stay as they are.
/// "Application Writer" → "Applier" (2026-12-02, reason: short, easy-to-read name, the same name in both languages)
func roleName(_ role: String) -> String {
    switch role.lowercased() {
    case "application writer": return "Applier"
    default: return role
    }
}
/// Pack (project) color: kept the same as the project colors in the command center (cc/app.html :root). Only the packs not there (Knowledge Map, Partnership) were set here.
/// An unknown pack gets a color derived from its name.
func packColor(_ pack: String) -> Color {
    func hex(_ v: Int) -> Color { Color(red: Double((v >> 16) & 255) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255) }
    switch pack.lowercased().replacingOccurrences(of: " ", with: "") {
    case "jobsearch": return hex(0x5f9e7c)
    case "aide": return hex(0x1d1e22) // Aide's color is ink black (2026-12-06 user)
    case "knowledgemap", "knowmap": return hex(0xc0587a)
    case "partnership": return hex(0xd9825f)
    default:
        let h = Double(pack.lowercased().unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 360 }) / 360
        return Color(hue: h, saturation: 0.55, brightness: 1.0)
    }
}
private let ease = Animation.easeInOut(duration: 0.28)
private let quick = Animation.easeOut(duration: 0.16) // Response to something pressed: appears quickly right from the start
private let drawerSpring = Animation.spring(response: 0.32, dampingFraction: 0.86)

/// Four bars that move with voice volume (talk mode indicator). With no sound they settle down flat.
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
    var aideHat = false // The small circle while idle: just the brushstroke circle, no name tag
    var forPack: String? = nil
    var showRoleChip = true // A role box carries the name in its title line, so the chip under the circle is left out (2026-12-06, user)
    var forRole: String? = nil // Circle of a role box: that role's hat and name chip (same shape as the circle of the Aide box)
    @State private var bump: Double = 0 // When a pack is plugged in, grows once and returns
    private var role: String? { forRole } // The circle of Aide itself is always the silver Aide: roles show only in role boxes (2026-12-06)

    // While idle it is a single still picture: it is not redrawn every frame (EnsoView · GatView stop their clocks when idle).
    // Measured on 2026-11-26: it kept drawing even while idle, so the Aide app used an average of 35% CPU over 11 hours 46 minutes.

    var body: some View {
        // 2026-12-06, reason: Aide = an ink wash brushstroke circle that never closes, role = a soul flame wearing a gat (traditional Korean hat) (Look.swift). The old wavering circle and hat were removed.
        Group {
            if let role {
                GatView(role: role, state: s.mode == "idle" ? "rest" : "think", size: 44)
            } else {
                EnsoView(mode: s.mode, level: s.level, size: 72, typing: s.writing && !s.draft.isEmpty, bare: aideHat, idleTurn: aideHat ? 40 : nil)
            }
        }
            .scaleEffect(1 + bump * 0.12)
            .frame(width: 72, height: 72)
            // The name chip always hangs under the circle (same rule as the hat): with a role, that role's name and color; without one, a white Aide chip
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

// Numbered list that drops down below the box when there is something to choose
struct ListDrawer: View {
    let list: UIList

    private var items: [String] { Array(list.items.prefix(10)) }
    // Two columns when there are many short items: 1–5 on the left, 6–10 on the right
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

// Tool icon: a rounded square tile like an app icon. After the address, #bg=color&pad=padding&zoom=zoom (src/icons.ts)
struct ToolIcon: View {
    let src: String
    private let size: CGFloat = 20

    private var parts: (path: String, bg: Color, pad: CGFloat, zoom: CGFloat) {
        // Safe even with an empty address (""): split returns an empty array, so components is used (empty address → default icon)
        let bits = src.components(separatedBy: "#")
        var bg = src.hasPrefix("sf:") ? Color(white: 0.28) : Color.white, pad: CGFloat = 2, zoom: CGFloat = 1
        if bits.count > 1 {
            for kv in bits[1].split(separator: "&") {
                let p = kv.split(separator: "=").map(String.init)
                guard p.count == 2 else { continue }
                switch p[0] {
                case "bg": if let v = Int(p[1], radix: 16) { bg = Color(white: (0.299 * Double((v >> 16) & 255) + 0.587 * Double((v >> 8) & 255) + 0.114 * Double(v & 255)) / 255) } // Tile color is brightness only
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
        .grayscale(1) // Site · app icons are black and white too
        .frame(width: size, height: size)
        .clipShape(tile)
        .overlay(tile.stroke(ink.opacity(0.1), lineWidth: 0.5))
    }
}

// Tools Aide is using: one per line (icon · what it does · running/done)
struct ToolsView: View {
    let steps: [WorkStep]
    @State private var open = false   // Collapsed: only one line for the current step (2026-12-04)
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

// Skill recording line: blinking black record tile · Recording 0:12 · 3 steps · Finish, with recent steps below (same shape as the tool lines)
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

// Thinking: three dots in turn
struct ThinkingDots: View {
    var label: String? = nil  // What it is doing now (e.g. uploading the resume). If none, "Thinking"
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

// Two boxes: the top one is what I say (stop button at the left end), the bottom one is Aide (pack at top left → circle wearing a hat, speech on the right, tools below)
struct OverlayView: View {
    @ObservedObject var s: OverlayState
    /// When putting it in the window: pin the content to the window's top right (not pinned when measuring the size)
    var pinned = false

    // Stop is shown only while Aide is working
    private var busy: Bool { ["thinking", "speaking", "tool", "working"].contains(s.mode) }
    private let replyWidth: CGFloat = boxWidth - 24 - 80 - 10   // Width of Aide's reply text (right of the hat circle)
    // What I said: shown in full once while I am speaking and right after sending (before Aide starts replying), then collapsed to one line (2026-12-05 user)
    private var heardFolded: Bool { s.mode != "listening" && !s.heardOpen && (s.mode == "speaking" || !s.reply.isEmpty) }

    // Tool lines: work steps + memories used (brain) + tools the AI uses (wrench)
    private var tools: [WorkStep] {
        s.steps // Each individual tool use passes by at the top right of the hat, and memories pile up in the memo box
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

    // Aide box: when after sending (thinking, speaking, working) or when a reply remains. Collapses when listening starts again.
    private var showAide: Bool { s.mode != "listening" && (busy || !s.reply.isEmpty || s.saidLog.pin != nil || s.usageOpen || !tools.isEmpty || !actions.isEmpty || !s.offers.isEmpty || s.inbox != nil || s.resume != nil) }
    private let slide = Animation.easeInOut(duration: 0.3)
    private var asksQuestion: Bool {
        return s.asks || s.askField != nil
    }
    /// Roles waiting for an answer (one overview line in the Aide box: only whose question it is, the buttons are in that role's box)
    private var waitingNames: [String] {
        var seen: [String] = []
        for r in s.roles where r.waiting && !seen.contains(r.askName) { seen.append(r.askName) }
        return seen
    }
    private var flashes: [ActivityItem] { s.activity.filter { $0.kind != "memory" && !s.flashGone.contains($0.id) } }
    private var memories: [ActivityItem] { s.activity.filter { $0.kind == "memory" } }
    private var actions: [ActivityItem] { s.activity.filter { $0.kind != "memory" } }

    /// tint: project color border (role box). Thickness · broken line still follow edge.
    private func panel<C: View>(_ edge: BoxEdge = .plain, tint: Color? = nil, probe: String, clips: Bool = false, @ViewBuilder _ c: () -> C) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return c().padding(12)
            .frame(width: boxWidth, alignment: .leading)
            .clipped(to: shape, if: clips) // So that outgoing text isn't drawn outside the box (over the card below) while it shrinks
            .background(shape.fill(silverFill))
            .cardProbe(probe)
            .overlay(shape.strokeBorder(tint.map { AnyShapeStyle($0) } ?? edge.stroke, style: edge.style).allowsHitTesting(false))
            .shadow(color: ink.opacity(0.18), radius: 12, y: 5)
    }

    // Box for what I say: left end = stop (while working) or mic (while listening), right = what I say (live while speaking)
    // My box: what I said on top (5 lines, scrollable), input line below (writing + send + 🎤). One box, like the input box in the Claude app.
    private var listening: Bool { s.mode == "listening" }
    private func clock(_ sec: TimeInterval) -> String { let n = max(0, Int(sec)); return String(format: "%d:%02d", n / 60, n % 60) }

    // Talk mode line: shown right below the input line only while it is on (voice bars · elapsed time · how to turn it off)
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
            // The input line is always in the same place at the very top. What I said attaches below it (the box grows only downward)
            VStack(alignment: .trailing, spacing: 8) {
                // One input field: send inside the right end of the text area, record at the far right (same order as the Claude Code input field). Buttons are vertically centered.
                // The icons are one family: circles of the same size, ink color. Send = filled circle, record = outlined circle. A circle with a white square is only for "stop".
                HStack(alignment: .center, spacing: 4) {
                    WriteField(s: s)
                    Button(action: { Overlay.shared.sendDraft() }) {
                        ZStack {
                            Circle().fill(s.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && s.mode != "listening" ? ink.opacity(0.14) : ink).frame(width: 24, height: 24)
                            Image(systemName: "arrow.up").font(.system(size: 11, weight: .semibold)).foregroundColor(paper)
                        }.frame(width: 28, height: 28).contentShape(Circle())
                    }.buttonStyle(.plain).help(L.t("보내기 (⏎)", "Send (⏎)"))
                    // This spot is always the mic: filled black when on, an empty mic when off. Pressing it while Aide is speaking or working is still the mic
                    // (talking over it). Stop (the square) is separate, at the top right of the Aide box (2026-11-26, reason: "let's separate the two").
                    Button(action: { Overlay.shared.micButton() }) {
                        ZStack {
                            if listening {
                                // Talk mode on: a circle filled black + bars that move with the voice (when off, it goes back to the empty mic below)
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
                // Continuing: take what is being said now as the answer to Aide's last question. ✕ starts fresh (2026-12-04).
                // The Aide box hides while listening, so this goes in my box, right above what I say
                if let c = s.continuing {
                    ContinueRow(mark: c).transition(.opacity)
                }
                if !s.heard.isEmpty || s.mode == "listening" {
                  Group {
                    if heardFolded {
                        // My collapsed words: one line + expand (if it all fits on one line, shown as is, without a button)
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
                        // Left-aligned (2026-12-03, reason: with right alignment the dictated text comes out right to left, like Arabic)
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

    // Aide box: border = color of the current pack (it works inside that pack), the pack name is a tab attached to the top edge
    /// Aide after handing work to a role: collapses into one line (who it was handed to, how many are done). Expands large only when Aide speaks directly.
    private var slim: Bool { !s.roles.isEmpty && s.offers.isEmpty && s.inbox == nil && s.resume == nil && (s.reply.isEmpty || s.sayBy != nil) && s.saidLog.pin == nil }
    // Thinking is only three words, so a small box (2026-12-04, reason: no big box is needed while thinking). One line for the current task; when expanded, past steps too
    private var thinkingSmall: Bool { busy && s.saidLog.pin == nil && s.mode != "speaking" && s.reply.isEmpty && s.offers.isEmpty && s.inbox == nil && s.resume == nil }
    private var toolRunning: Bool { actions.contains { $0.state == "run" } }
    // While handing off interrupted work to continue (2026-12-08, reason: can't tell whether it has stopped or is being called): if there is nothing to say or ask, the small box shows
    // the working circle (the bleed gets faster, it does not spin) and "Resuming · task". If Aide is speaking or there is something else, the same line inside the big box (ResumeBar)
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
        // 2026-12-07, reason: while asking and waiting for an answer, only "0 of 2 done" was visible. If main is thinking, "Thinking" (what it is doing now),
        // otherwise say what was handed off. If main is waiting for the roles it handed work to (gather), that is not thinking but handed-off work.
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
            // While main is thinking or using tools: the current-task chip also on the small box after handoff
            if thinking || toolRunning { NowChip(items: actions, s: s) }
            if s.usageOpen { UsagePanel(s: s) }
        }
    }

    /// The two window buttons at the top right of a role box: collapse to one line (–) and close (✕) (2026-12-07, reason: the collapse control is awkward; on the right like a browser,
    /// small, looking like buttons unlike chips, and able to close things that won't be done). Close = "I won't do it": if it is working, it stops (coworker.ts closeBox)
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

    /// A role at work: small, in one line, like the Aide box after handoff (2026-12-03, reason: small while working, like the main Aide box).
    /// Small hat circle · role name and assigned task · one line for the tool in use · stop · hide. Expands to the big box when there is something said or when it finishes.
    private func roleSlim(_ r: RoleItem) -> some View {
        // 2026-12-05, reason: what a role is doing while it works doesn't catch the eye (one gray line with no icon). As in the Aide box, put
        // tool chips with icons below (ActionChips: one line for the current tool + count, click for all tools used so far).
        // 2026-12-06, reason: what is being done now matters most. Before, circle · role chip · assigned task · model · collapse · stop · hide were
        // all on one line, so the assigned task was cut off at seven characters ("Stopped at rest…"). So the name tag (project · role · model) moves up into a tab straddling the top edge,
        // and inside the box there are only the assigned task (up to two lines) + one status button to its right (stop · done check · stopped), and below it the tool in use.
        return VStack(alignment: .leading, spacing: 7) {
                // The same role continues after getting an answer: what the answer was, shown small above (2026-12-07, the box reacts when you answer)
                if r.state == "run" && !r.answer.isEmpty {
                    Text(r.answeredLine).font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink.opacity(0.5))
                        .lineLimit(1).truncationMode(.tail).transition(.opacity)
                }
                HStack(alignment: .center, spacing: 9) {
                    GatView(role: r.role, state: s.sayBy == r.id ? "speak" : r.state == "run" ? "think" : "rest", size: 44, mono: r.isSelf) // Spirit flame wearing a gat (traditional Korean hat): spins while working
                    Text(r.title).font(.system(size: 13, weight: .semibold)).foregroundColor(ink.opacity(0.88))
                        .lineLimit(2).truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(r.title)
                    if let o = r.open, !o.isEmpty {
                        // Open the application tab · log in: bring that task's tab to the front (/api/role/open)
                        Button(action: { Overlay.shared.requestOpenRole(r.id) }) {
                            Text(o).font(.system(size: 11, weight: .semibold)).foregroundColor(paper).lineLimit(1).fixedSize()
                                .padding(.horizontal, 9).padding(.vertical, 4)
                                .background(Capsule().fill(ink))
                        }.buttonStyle(.plain).help(L.t("이 일의 탭 열기", "Open this work's tab")).transition(.opacity)
                    }
                    roleStatus(r)
                }
                if r.isExample && r.state == "done" { exampleReport(r) }
                if (r.unheard || r.isExample) && !r.hearKey.isEmpty { HStack { Spacer(minLength: 0); HearButtons(r: r) } }
                if r.state == "ask" {
                    // Work that ended with a question (2026-12-07): explanation of the situation, the question, two answer buttons. Once answered, the answer shows instead of the buttons
                    askBlock(r).transition(.opacity)
                } else if r.state == "done" && !r.answer.isEmpty {
                    Text(r.answeredLine).font(.system(size: 11.5, weight: .semibold)).foregroundColor(ink.opacity(r.skipped ? 0.45 : 0.72))
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(.opacity)
                } else if !(r.isExample && r.state == "done") && !s.expanded.contains("role-steps-\(r.id)") {
                    // past tool lines are hidden by default; while it works the current one stays. A stopped box shows its last
                    // line, and with "Always show history" a finished one does too
                    if !r.steps.isEmpty && (r.state == "run" || r.state == "fail" || s.historyAlways) {
                        NowChip(items: r.steps, s: s)
                    } else if r.state == "run" {
                        ThinkingDots()
                    } else if r.unheard {
                        Text(L.t("보고 대기", "Report waiting")).font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.45))
                    } else if r.state == "fail" {
                        Text(L.t("멈춤", "Stopped")).font(.system(size: 11, weight: .medium)).foregroundColor(ink.opacity(0.45))
                    }
                }
                // the down arrow on the top edge: under whatever the card shows, the memories and tools of this role
                if s.expanded.contains("role-steps-\(r.id)") && !r.steps.isEmpty {
                    UsedList(s: s, items: r.steps)
                        .padding(.horizontal, 8).padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink.opacity(0.035)))
                        .transition(.opacity)
                }
            }
            .padding(.top, 5) // So that the bottom of the top-edge tab doesn't cover the hat
    }

    /// A finished example card of the first run: the last tools it used, then its report line, as the walk tells it
    private func exampleReport(_ r: RoleItem) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            if !r.steps.isEmpty && !s.expanded.contains("role-steps-\(r.id)") {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Tools used \u{00b7} \(r.steps.count)").font(.system(size: 10.5, weight: .semibold)).foregroundColor(ink.opacity(0.45))
                    ForEach(r.steps.suffix(2)) { a in ActionChip(a: a, s: s) }
                }
                .padding(.horizontal, 8).padding(.vertical, 6).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ink.opacity(0.035)))
            }
            if !r.reply.isEmpty {
                Text(r.reply).font(.system(size: 12, weight: .medium)).foregroundColor(ink.opacity(0.78))
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// What straddles the top edge of an open role box: project tab · model · history · collapse · close
    private func roleTabs<V: View>(_ card: V, _ r: RoleItem, open: Bool) -> some View {
        card
        // Top edge, left: project tab (2026-12-06, reason: color alone makes it confusing which project it is), and right next to it role · model.
        // The hat is the role, the tab is the project. It straddles the gap between boxes (18). Hide is small, at the top right corner.
        .overlay(alignment: .topLeading) {
            if open {
                HStack(spacing: 5) {
                    TagStrip(pack: r.shownPack, role: r.shownRole)
                }
                .offset(x: 14, y: -12).allowsHitTesting(false)
            }
        }
        // Model: small gray text in the top right corner (left of the collapse · close buttons). 2026-12-06 user
        // To its right, the small down arrow that opens the memories and tools this role used: on every box that has tool lines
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
                    if !r.steps.isEmpty { ExpandButton(s: s, key: "role-steps-\(r.id)", onEdge: true) }
                }
                .offset(x: -44, y: -9)
            }
        }
        .overlay(alignment: .topTrailing) { if open { windowButtons(r).offset(x: 4, y: -9) } }
    }

    /// Status spot of a role box (right of the assigned task, always the same place): working = stop (square), waiting for answer = filled question mark, stopped = filled octagon ✕,
    /// waiting to report = filled speech bubble, done = faint empty circle check, skipped = fainter empty circle minus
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

    /// Expand · collapse for long text (2026-12-07, reason: seen cut off, it can't be understood)
    private func moreButton(_ key: String, open: Bool) -> some View {
        Button(action: { withAnimation(smooth) { if open { s.textOpen.remove(key) } else { s.textOpen.insert(key) } }; Overlay.shared.relayout() }) {
            HStack(spacing: 3) {
                Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                Text(open ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold))
            }.foregroundColor(ink.opacity(0.5)).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    /// Inside of a role box that ended with a question: one or two lines of context · question · affirmative button and no button (/api/role/open?task=ask:yes:… · ask:no:…)
    private func askBlock(_ r: RoleItem) -> some View {
        let w = boxWidth - 24
        let open = s.textOpen.contains(r.id)
        // When expanded, the context and the full report text below it. If the report text is only the context, show it just once
        let flat = { (t: String) in t.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }
        let more = !r.body.isEmpty && flat(r.body) != flat(r.context)
        let full = [flat(r.body).contains(flat(r.context)) ? "" : r.context, more ? r.body : (flat(r.body).contains(flat(r.context)) ? r.context : "")]
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        let folds = more || lineCount(r.context, size: 11.5, weight: .regular, width: w) > 3 || lineCount(r.reply, size: 12.5, weight: .semibold, width: w) > 3
        return VStack(alignment: .leading, spacing: 6) {
            if open && !full.isEmpty {
                // If very long, scroll inside the box
                ScrolledText(text: full, size: 11.5, weight: .regular, width: w, color: ink.opacity(0.72), align: .leading, lines: 14, fromTop: true)
            } else if !r.context.isEmpty {
                Text(r.context).font(.system(size: 11.5)).foregroundColor(ink.opacity(0.6))
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // There is only one question mark: the status spot right of the assigned task (roleStatus). No icon before the question text (2026-12-07 user)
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

    /// A question removed from the boxes after a long time without an answer (2026-12-09): it is in Needs attention in the command center. Click for that screen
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

    /// Role box: always small (2026-12-05, reason: a role box only needs who is working, the tool in use, and the stop button). Aide receives what the role says
    /// and says it in the Aide box (cc/main.ts: role reports go to main first). If it ends with a question, answer buttons on this box (2026-12-07).
    // The collapsed line and the open box are the same box (one background · one border): when collapsing and expanding, the border grows and shrinks together with the card below
    private func roleBox(_ r: RoleItem) -> some View {
        let open = unfolded(r)
        // A thinking box with no project ("PM at Aide") is Aide itself: the silver border of the Aide box regardless of state, thick only while listening
        let edge: BoxEdge = r.isSelf ? (r.listening ? .aideLive : .aide) : r.listening ? .live : r.state == "ask" ? .ask : r.state == "fail" ? .fail : r.state == "run" ? .run : r.unheard ? .unheard : .done
        let line: BoxEdge = r.unheard ? .unheard : .done // Border of the collapsed line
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
        // There is only one border: if it is swapped by a branch (if) between collapsed · open, the new border is drawn first at its final size and looks doubled.
        // The open box is stroked inward (by half the line width, like strokeBorder), the collapsed line is stroked straddling the edge
        .overlay(
            shape.inset(by: open ? edge.style.lineWidth / 2 : 0)
                .stroke(r.pack.isEmpty ? (open ? edge : line).stroke : AnyShapeStyle(packColor(r.pack).opacity(open ? (edge == .done ? 0.55 : 0.9) : (r.unheard ? 0.9 : 0.5))),
                        style: (open ? edge : line).style)
                .cardProbe("edge:\(r.id)")
                .allowsHitTesting(false)
        )
        .shadow(color: ink.opacity(open ? 0.18 : 0.1), radius: open ? 12 : 4, y: open ? 5 : 1)
        return roleTabs(card, r, open: open) // Don't split the box with a branch (if): if split, collapsing and expanding creates a new box
    }

    // What gets expanded: newly created cards (Overlay.openNew) and ones the user opened (both userOpen), and the card being listened to now. The rest are one line (2026-12-09)
    private func unfolded(_ r: RoleItem) -> Bool {
        s.userOpen.contains(r.id) || ((r.listening || s.reading == r.id) && s.minimized[r.id] != r.state)
    }

    // Consecutive collapsed lines are packed tightly; next to the Aide box or an expanded box, keep boxGap as is
    private func roleGap(_ r: RoleItem) -> CGFloat {
        guard let i = s.roles.firstIndex(where: { $0.id == r.id }), i + 1 < s.roles.count, !unfolded(r), !unfolded(s.roles[i + 1]) else { return boxGap }
        return foldedGap
    }

    // Paging through what Aide said earlier (Said.swift): ‹ 3 / 8 ›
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
    /// Straddles the top edge of the box, left of the "Needs attention" mark (2026-12-10 user). live: the words currently shown in that box (small boxes have none)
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
                // Top left: speech speed · current model · computer use. Top right: stop (only while Aide is speaking or working)
                HStack(alignment: .center, spacing: 6) {
                    EngineBadges(s: s, expand: canExpand)
                    if busy {
                        // Black circle with a square = stop: stops the speech and what main was doing. Roles working in the background keep going (2026-12-07, roles are stopped with the stop on their own box)
                        Button(action: { Overlay.shared.requestStop() }) {
                            StopDot(size: 22)
                        }.buttonStyle(.plain).help(L.t("멈추기 (말과 지금 하던 일. 역할은 제 상자에서)", "Stop (speech and the current turn; roles stop in their own box)"))
                            .transition(.opacity)
                    }
                    CloseButton()
                }
                if s.usageOpen { UsagePanel(s: s).transition(.opacity) }
                // Shortcut: the code sent these words directly, without the model choosing. If wrong, undo with "not this" (2026-12-04)
                if let sc = s.shortcut {
                    ShortcutRow(mark: sc).transition(.opacity.combined(with: .move(edge: .top)))
                }

                HStack(alignment: .top, spacing: 10) {
                    // Left: Aide's brushstroke circle and name tag
                    ZStack(alignment: .leading) {
                        // Clicking the circle (head) by hand is for typing (the mic is not turned on; if Aide was speaking, it stops speaking).
                        // Speaking is turned on only with the right command or the mic button on the input line (2026-11-26, reason: click is for typing, command is for speaking).
                        Button(action: { Overlay.shared.openWrite() }) {
                            OrbView(s: s).frame(width: 64, height: 64).contentShape(Circle())
                        }.buttonStyle(.plain).help(L.t("쓰기 (에이드의 말은 멈춰요)", "Write (Aide stops talking)"))
                        // (Typing is done in the input field above: no pencil inside the Aide box)
                    }
                        .padding(.top, 8)
                        .padding(.bottom, 12) // Spot for the name chip (always there)
                        .frame(width: 80)
                    // Right: Aide's words (the words when speaking, three dots when thinking)
                    VStack(alignment: .leading, spacing: 6) {
                        if let old = s.saidLog.shown, s.mode != "listening" {
                            // While paging through (cleared when new words arrive). Answer buttons belong to the current words, so they are hidden
                            ScrolledText(text: old, size: 14, weight: .semibold, width: replyWidth, align: .leading, lines: 14, fromTop: true)
                                .id(s.saidLog.pin)
                        } else if !s.reply.isEmpty && s.mode != "listening" {
                            // Like a chat: my words on the right, Aide's on the left
                            // Screen space needs a reason (2026-12-04). 2026-12-05, reason: three lines feel cramped, 5 lines should be visible.
                            // So up to 5 lines always show (short text only as tall as it is), and expand appears only past 5 lines (expanded shows 14 lines, scroll beyond that)
                            SpokenText(s: s, width: replyWidth, lines: s.mode != "speaking" && s.replyOpen ? 14 : 5)
                                .transition(.asymmetric(insertion: .opacity, removal: .identity)) // The dots and the text share one spot: the outgoing one gets out of the way at once
                            if s.mode != "speaking" && lineCount(s.reply, size: 14, weight: .semibold, width: replyWidth) > 5 {
                                Button(action: { withAnimation(smooth) { s.replyOpen.toggle() }; Overlay.shared.relayout() }) {
                                    HStack(spacing: 3) {
                                        Image(systemName: s.replyOpen ? "chevron.up" : "chevron.down").font(.system(size: 8.5, weight: .bold))
                                        Text(s.replyOpen ? L.t("접기", "Less") : L.t("펼치기", "More")).font(.system(size: 10.5, weight: .semibold))
                                    }.foregroundColor(ink.opacity(0.45))
                                }.buttonStyle(.plain).transition(.opacity)
                            }
                            // So the user can choose right away when Aide asks: Yes · No · Type it yourself (if there is a separate list of choices, the list replaces these)
                            if !busy && (s.list == nil || s.askField != nil) && asksQuestion {
                                QuickAnswers(s: s).transition(.opacity)
                            }
                        }
                        // "Thinking": when there are no words yet, or while it keeps working after saying something. What it is doing now shows in the chips below
                        if busy && (s.reply.isEmpty || s.mode != "speaking") {
                            ThinkingDots(label: actions.isEmpty && !showSteps ? tools.last?.text : nil).transition(.asymmetric(insertion: .opacity, removal: .identity))
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
                }
                // Work cut off last time: what was cut off, plus "Continue · Drop it"
                if let rs = s.resume {
                    ResumeBar(resume: rs, s: s).transition(.opacity)
                }
                // Waiting for an answer (who) · N reports of finished work, with the report list below (each row: hear now · skip). The answer buttons are in the role box
                if s.inbox != nil || !waitingNames.isEmpty {
                    InboxBar(inbox: s.inbox, waiting: waitingNames, pack: s.pack).transition(.opacity)
                }
                if !s.offers.isEmpty {
                    OfferButtons(offers: s.offers, pack: s.pack).transition(.opacity)
                }
                // Lower layer: tools
                if showSteps {
                    ToolsView(steps: tools)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ink.opacity(0.04)))
                        .transition(.opacity)
                }
                // What Aide did: action chips (words are thoughts, chips are actions)
                if showActions {
                    historyBox.transition(.opacity)
                } else if (busy && (s.mode != "speaking" || toolRunning)) || !s.why.isEmpty {
                    // What it is doing now shows even when collapsed. In the first run (a Why is set) also while Aide waits for the user
                    NowChip(items: actions, s: s).guideLight(s.light == "now").transition(.opacity)
                }
                if !s.why.isEmpty { WhyLine(text: s.why).padding(.top, -4).transition(.opacity) }
                // The screen Aide saw: below Aide. On a new capture it expands for 3 seconds, then collapses
                if !s.shots.isEmpty {
                    ShotStrip(s: s, width: boxWidth - 24)
                        .transition(.opacity)
                }
            }
    }

    /// There is one Aide box: small (resuming · after handing off · thinking) and large are the same box with its contents changing. When the box was swapped out,
    /// the new box appeared first at its fully grown size and covered the card below (2026-12-23). With one box, its border grows and shrinks together with the card below.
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
        // Earlier words ‹ › and Needs checking N (task board): left of the Command Center arrow, straddling the top edge
        .overlay(alignment: .topTrailing) {
            if !small {
                HStack(spacing: 6) {
                    saidArrows(live: s.reply)
                    if s.myTurn > 0 { MyTurnPill(n: s.myTurn).transition(.opacity) }
                }.offset(x: -18, y: -9).transition(.opacity)
            }
        }
        // Pack tabs: attached straddling the box's top edge
        .overlay(alignment: .topLeading) {
            if !small, let pack = s.pack {
                TagStrip(pack: pack)
                    .id(pack)
                    .offset(x: 14, y: -12)
                    .transition(.asymmetric(insertion: .offset(y: -22).combined(with: .opacity), removal: .offset(y: -14).combined(with: .opacity)))
            }
        }
    }

    // View this conversation in the Command Center: top right of the Aide box.
    // A less important button: gray, placed straddling the box's top right corner (so it takes no room from the text)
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

    // At rest: a brushstroke circle on paper + a pencil in hand.
    // Clicking the circle (head) or the pencil opens the writing box (the mic is not turned on). To speak, use the right command.
    private var miniBox: some View {
        ZStack(alignment: .bottomLeading) {
            Button(action: { Overlay.shared.openWrite() }) {
                // Just the brushstroke circle, with no paper background (2026-12-06, user). Even when closed it turns according to the state (thinking, speaking, listening).
                OrbView(s: s, aideHat: true)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help(L.t("Aide · 누르면 쓰기 · 말하기는 오른쪽 command · 끌어서 옮기기 · 두 번 클릭하면 원위치", "Aide · click to write · right command to speak · drag to move · double-click to reset"))
        }
        // Two arms: a pencil in the left hand (writing), a command key in the right (speaking). Either one starts in a single step.
        .overlay(alignment: .leading) {
            arm("pencil", help: L.t("쓰기", "Write")) { Overlay.shared.openWrite() }.offset(x: 8, y: 17) // Overlapping the body slightly: like hands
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

    // The two buttons at the top right of the memo box: view in the Command Center · hide for this turn
    private var boxButtons: some View {
        HStack(spacing: 4) {
            Button(action: { s.activityHidden = true; Overlay.shared.relayout() }) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundColor(ink.opacity(0.4))
                    .frame(width: 20, height: 20).background(Circle().fill(ink.opacity(0.06)))
            }.buttonStyle(.plain).help(L.t("이번 말 동안 숨기기", "Hide for this turn"))
        }
    }

    // Memo box: below Aide's answer. Shows the memos this judgment was based on and lets you edit them right there. ✕ hides it for this turn.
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

    // Always in place: my box (my words + input line) → Aide's answer (5 lines each, scrolling)
    @ViewBuilder private var heads: some View {
        // ESC sits on the input card's top right corner, where a role card has its X (the card keeps 11pt above it so the key
        // and its shadow are not cut at the window's edge). It is laid over restartBlocked: the Esc key closes during a restart too
        mine.restartBlocked(restarting)
            .overlay(alignment: .topTrailing) {
                WindowButton(symbol: "xmark", help: L.t("닫기 (Esc)", "Close (Esc)"), text: "ESC") { Overlay.shared.closeChat() }
                    .offset(x: 4, y: -9)
            }
            .padding(.top, 11)
            .zIndex(3)
        // Restarting: a small box right below my box (this app stays and shows it even while Aide is off)
        if let rs = s.restart {
            RestartBox(info: rs).zIndex(2.5).transition(cardFade)
        }
        // Fade only when appearing (2026-11-26: when vertically stacked boxes slid in, they pushed each other and juddered)
        if showAide || !s.roles.isEmpty || s.parked > 0 {
            aide.restartBlocked(restarting).zIndex(2).transition(.opacity)
        }
    }

    private var restarting: Bool { s.restart?.blocking == true }

    /// When a card appears in or disappears from the column: it fades in after the boxes below have fully made room (slide 0.3 s), and when it disappears it is removed at once.
    /// Fading in or out during the move drew it overlapping the card that was moving (2026-12-23)
    private var cardFade: AnyTransition { .asymmetric(insertion: .opacity.animation(.easeIn(duration: 0.15).delay(0.3)), removal: .identity) }

    private var hasBelow: Bool {
        !s.roles.isEmpty || s.parked > 0 || showMemoryBox || (s.list != nil && s.askField == nil)
    }

    // What stacks below Aide: if it runs past the screen, only this part scrolls (BoxScroll.swift). Each item has its own top gap (so tabs are not clipped when scrolled to)
    private var below: some View {
        VStack(alignment: .trailing, spacing: 0) {
            // One box for each working role. The newer it is, the higher it sits, right under the Aide box (2026-12-09, user)
            ForEach(s.roles.reversed()) { r in
                roleBox(r).padding(.top, roleGap(r)).scrollBox(r.id).zIndex(1.5).transition(cardFade)
            }
            if s.parked > 0 {
                parkedRow.padding(.top, boxGap).zIndex(1.45).transition(cardFade)
            }
            // Written memos stack one by one below the Aide box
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

    // Insert the scroll only when putting it in the window. When measuring size (pinned = false), the fully expanded height must come out.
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
        VStack(alignment: .trailing, spacing: 18) { // Gap for the pack tabs on the Aide box's top edge
            if let rec = s.rec {
                RecBar(rec: rec).restartBlocked(restarting).transition(.opacity)
            }
            // The small circle and the expanded box swap overlapping in the same spot. Stacked vertically, both are present during the change,
            // so the new box appears below and then jumps up into place (the judder the user saw).
            ZStack(alignment: .topTrailing) {
                if s.mini && !s.writing && !s.compact {
                    miniBox.restartBlocked(restarting).transition(.opacity)
                } else if !s.compact {
                    stack.transition(.opacity)
                }
            }
            // The whole card turned over: silver becomes black, black words become white
            .modifier(Inverted(on: s.escCard && !s.mini))
        }
        .tint(ink) // The cursor, text selection and spinner are also black instead of the Mac's accent color
        .padding(.horizontal, 14).padding(.bottom, 18) // So the shadow is not clipped at the window edge
        .fixedSize(horizontal: false, vertical: true)
        // The top pinning goes "inside" the animation. If it is outside, the size changes slowly while the position changes at once, so the content
        // moves as if center-aligned: when the box grew by 42pt, the whole thing jumped down 21pt and then came back up over 0.3 s
        // (2026-11-26, recorded the screen at 75fps and measured the box position frame by frame. The "bottom to top" judder the user saw).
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
        .animation(quick, value: s.mini)       // Small circle ↔ expanded box: short, so it responds as soon as it is clicked
        .animation(quick, value: s.writing)
        .animation(ease, value: s.expanded)
        .animation(ease, value: s.activityHidden)
        .animation(quick, value: s.mode == "listening")
        // All animations on values that change box heights go here (on the whole column). If put inside a card, the card grows and shrinks slowly while the boxes below
        // move in one jump, so the Aide box covered the card below while it was shrinking (2026-12-23)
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

private struct Inverted: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        if on { content.colorInvert() } else { content }
    }
}

/// Aide's answer: while speaking, it comes out one character at a time at speech speed (so the text does not get ahead of the voice).
/// When not speaking (a written-only answer, or after it has finished speaking), it all shows at once. Past 5 lines it pushes upward, following where the speech is.
struct SpokenText: View {
    @ObservedObject var s: OverlayState
    let width: CGFloat
    var owner: String? = nil   // If this is a role box's text, that box's id (it darkens along only when that box speaks)
    var text: String? = nil    // The role box's text (if none, Aide's answer)
    var lines: CGFloat = 5     // Number of visible lines (Aide box: 5 lines while speaking, 2 lines once finished)
    private var full: String { text ?? s.reply }
    private var talking: Bool { s.mode == "speaking" && s.sayBy == owner }
    // The whole answer text is visible at once (faint). It is dark only up to where the voice has reached: shown = length of the dark text (in UTF-16 units).
    // Aide reports the start (said) and end (sayTo) of the sentence now being spoken, and in between it follows at the voice's speed.
    // Darkening goes character by character (2026-12-03 afternoon, reason: by character, not by word. In the morning it went sentence → word). Eyes before ears:
    // characters darken a little before the sound, and the scroll to the next line finishes before that line is spoken (user: I see it with my eyes first, then hear it).
    // Near the end of a sentence the scroll moves ahead to the next sentence (the next sentence's start time arrives when its audio is played).
    // Aide reports when the sound starts (sayAt): Aide sends the sentence to the box first and plays the sound a little later.
    @State private var shown = 0
    @State private var look = 0    // The spot the scroll follows: a little ahead of the dark part (so that line is seen before it is heard)
    @State private var timer: Timer?
    @State private var last = ""  // The text shown until just now (if it changes to a different answer, follow from the start again)
    @State private var localAt = 0.0 // When Aide did not give sayAt: the time this sentence was received
    // About how many characters a Korean voice reads per second at 1x speed (11 characters at 1.25x). Used only when the sentence length (sayMs) is unknown.
    private let perSecondAt1x = 8.8
    private let tick = 1.0 / 30
    private let charAhead = 120.0   // How long characters darken ahead of the sound (ms)
    private let lineAhead = 600.0   // How far the scroll runs ahead of the sound (ms): the 0.4 s scroll animation finishes before the sound
    private func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
    /// The character position (UTF-16) the voice has reached at that time (ms). past: keep advancing at the same pace even after the current sentence ends (so the scroll can look ahead to the next sentence)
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
    /// The dark part: snapped to character boundaries so it does not break in the middle of a character (such as an emoji)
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
        // The dark part never moves backward (any remaining characters of the previous sentence all darken when the next sentence arrives)
        let w = charAt(full, at: t + charAhead)
        if w > shown { shown = w }
        let l = charAt(full, at: t + lineAhead, past: true)
        if l > look { look = l }
    }
    private func sync(_ full: String) {
        let n = full.utf16.count
        if !full.hasPrefix(last) && !last.hasPrefix(full) { shown = 0; look = 0 } // Not text appended to the old one, but a new answer
        last = full
        if shown > n { shown = n }
        // If this text isn't the one being spoken, it's all dark (finished speaking, a text-only reply without sound, or another box is speaking)
        if !talking { timer?.invalidate(); timer = nil; shown = n; look = n; return }
        if localAt == 0 { localAt = nowMs() }
        // Everything up to the start of the current sentence has already been spoken. If the dark part is ahead of that, leave it as is (moving back makes the scroll jump up)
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

/// Text that shows at most 5 lines and scrolls beyond that. The height is calculated in advance (the same value has to come out when setting the window size).
/// How many lines at this width (whether an expand button is needed: only when longer than the visible lines)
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
    var sizeFor: String? = nil // Measure the height with this text (text that appears one character at a time: reserve the height of the fully shown text in advance so the window size fits)
    var lead: String? = nil    // The leading part of the text to show dark (Aide's reply: dark up to what has been spoken, the rest faint). If nil, all one color
    var look: Int? = nil       // Position the scroll follows (UTF-16). If absent, the end of the dark part. If it's ahead of the dark part, that line comes up before the sound
    var fromTop = false        // Text expanded for reading: shown from the first line, without following the end

    private var font: NSFont { NSFont.systemFont(ofSize: size, weight: weight) }
    private var lineH: CGFloat { NSLayoutManager().defaultLineHeight(for: font) }
    private var fullH: CGFloat { height(of: text) }
    @State private var shownH: CGFloat = 0 // Height of the whole text as actually drawn on screen (measured to base the line height on what's on screen)
    /// When the whole text is laid out at this width: (total line count, number of the line holding the nth character (UTF-16) from the start). Line numbers start at 1; if n is 0, it's 0.
    /// Measuring the leading part on its own puts words wrapping to the next line in different places, so the lines get out of step: lay out the whole text and find that character's line.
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
        // Bottom edge of the "next line" after the line the voice is on: align this with the floor of the visible area (one line below the spoken line is shown ahead).
        // Line height is counted from the height drawn on screen: it differs slightly from the calculated height, and using that as is makes a line look half cut off.
        let ln = lead.map { lines(upTo: max(look ?? 0, $0.utf16.count)) } ?? (all: 0, at: 0)
        let oneLine = ln.all > 0 && shownH > 0 ? shownH / CGFloat(ln.all) : lineH
        let at = min(CGFloat(ln.at + 1) * oneLine, shownH > 0 ? shownH : .greatestFiniteMagnitude)
        let scrolled = lead != nil && fullH > h && at > h + 1 // There are lines that have scrolled off the top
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
                        // The line where the dark text ends (long replies scroll following the line the voice is on)
                        if lead != nil { Color.clear.frame(width: 1, height: 1).padding(.top, max(0, at - 1)).id("at") }
                    }
                    Color.clear.frame(height: 0).id("end")
                }
            }
            .frame(width: width, height: h)
            // When text that follows the end (my words being transcribed) overflows, change the height without animation. If the text grows inside the box's animation, at the moment of moving
            // to the end the height of the whole text is still the old value, so it can't reach the new line, and the bottom line stayed hidden until the next caption came
            // (2026-12-09, reason: when the speech gets long, the line being spoken is hidden. Measured with scripts/test-heard-scroll.mts)
            .transaction { if lead == nil && !fromTop && fullH > h { $0.animation = nil } }
            // Overflowing lines fade at the edges (so a half-cut line doesn't look sharply chopped): top is lines already passed, bottom is lines not reached yet
            .mask(VStack(spacing: 0) {
                LinearGradient(colors: [.black.opacity(scrolled ? 0 : 1), .black], startPoint: .top, endPoint: .bottom).frame(height: 14)
                Color.black
                LinearGradient(colors: [.black, .black.opacity(lead != nil && fullH > h && !done ? 0 : 1)], startPoint: .top, endPoint: .bottom).frame(height: 14)
            })
            .onChange(of: text) { _ in if lead == nil && !fromTop { proxy.scrollTo("end", anchor: .bottom) } }
            // Only when the line changes, follow smoothly one line at a time (moving on every character jumps all at once). The line after the spoken line sits at the floor:
            // the text is always aligned toward the bottom, with one next line shown ahead below. Once everything is spoken, go to the end.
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

/// One activity line: icon · title · ×N · in progress/done · expand arrow. Pressing it expands the details.
struct ActivityRow: View {
    let a: ActivityItem
    @ObservedObject var s: OverlayState
    var trailing: AnyView? = nil
    // Memos start expanded (so the basis can be seen and fixed right away). Pressing collapses them.
    private var open: Bool { s.expanded.contains(a.id) != !a.notes.isEmpty }
    private func sf(_ icon: String) -> String { icon.hasPrefix("sf:") ? String(icon.dropFirst(3)) : "wrench.and.screwdriver.fill" }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 6) {
            Button(action: {
                // expanded means "lines set opposite to the default" (memos are expanded by default): remove if present, add if not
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
                    // With many memos the box overflows the screen: beyond 3, fix the height and scroll inside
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

/// Answer Aide's question right away: suggested answers one per line (press to send) + a field below to write directly.
/// If it asked about an application form field, the suggestions are the options and the answer Aide picked; for a plain question, yes · no.
struct QuickAnswers: View {
    @ObservedObject var s: OverlayState
    @State private var text = ""
    @FocusState private var focused: Bool
    private var picks: [String] {
        if s.askField != nil { return s.list?.items ?? [] }
        return s.picks // Button names are decided by code (src/ask-buttons.ts) and sent over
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
            // Direct writing field: you can just write here without pressing anything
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

/// Height the memos actually take up (measured in advance so the scroll box isn't made larger than its content)
func notesHeight(_ notes: [MemNote]) -> CGFloat {
    let font = NSFont.systemFont(ofSize: 11.5)
    let w = boxWidth - 24 - 6 - 14 - 11 - 20  // box interior − scroll margin − memo interior − dot − saved indicator
    return notes.reduce(0) { h, n in
        if n.title != nil { return h + 26 }  // Title is one line (measured again when expanded)
        let r = (n.text as NSString).boundingRect(with: NSSize(width: w, height: .greatestFiniteMagnitude),
                                                  options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
        return h + ceil(r.height) + 10 + 3
    }
}

/// One memo line: edit it directly. ⏎ or clicking elsewhere saves; saving it empty deletes it.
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

/// Lets the first click reach the button right away even in a panel that isn't in front (so collapse and edit work with one press)
final class FirstMouseHost<V: View>: NSHostingView<V> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Panel that receives the keyboard so text can be written (a borderless panel can't by default)
final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    /// ⌘V/C/X/A/Z in the write box. The app is an accessory with no Edit menu and this panel never
    /// activates it, so AppKit has no key window to route these shortcuts to: send the edit action
    /// straight to this panel's focused field. Keys by position (keyCode), so it works with Korean (Hangul) input too.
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

/// Write field: Enter = send, Shift+Enter = line break, esc = close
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
            .padding(.leading, 10).padding(.vertical, 10)   // The box (white background and border) is drawn by the outer row that also wraps the buttons
            .onSubmit { Overlay.shared.sendDraft() }
            .onExitCommand { Overlay.shared.closeChat() }
            .onAppear { if s.writing { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { focused = true } } }
            .onChange(of: s.focusTick) { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { focused = true } }
            .onChange(of: focused) { f in if f { Overlay.shared.inputFocused() } }
            .onChange(of: s.draft) { d in
                if s.notice != nil { s.notice = nil }
                // Starting to type while listening turns off voice mode (like the mic in Claude's input box: typing or speaking, one at a time)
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
        // Don't read the ui.json left by the previous run (so the last words don't reappear on restart)
        if let path = controlPath, let m = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date {
            controlStamp = m
        }
        // Content is pinned to the window's top right. The window size is set by hand (immediately when growing, after the animation ends when shrinking)
        let root = OverlayView(s: state, pinned: true)
        let host = FirstMouseHost(rootView: root)
        host.sizingOptions = []
        let p = KeyPanel(contentRect: NSRect(x: 0, y: 0, width: boxWidth, height: 120),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        // Turn the window shadow off: macOS draws it like a black border around the whole window (including the empty space above the pack tab), and it only catches up late after the size changes.
        // Use only the shadow and pack-color glow drawn by SwiftUI for each box.
        p.hasShadow = false
        p.level = .statusBar
        // Accept clicks so the stop button can be pressed, but don't take focus (nonactivatingPanel)
        p.ignoresMouseEvents = false
        p.becomesKeyOnlyIfNeeded = true
        p.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        // Don't change the size of the content board (host): keep a board longer than the screen pinned to the top of the window, and let the window clip only the visible part over it.
        // If the board size also changes with the window size, whatever animation is running at that moment (tool row, screenshot expanding…) also applies
        // to the position of the whole content. The position is center-based, so when the window grew by 42pt the content jumped down 21pt and rose back over 0.3s
        // (2026-11-26, measured from a 75fps recording. The "moving back and forth as if center-aligned" the user saw).
        // Same for width: if the board's width follows the window, when the small circle (100pt) unfolds into the input box (414pt) the circle jumped to the window's left edge
        // for two frames (2026-11-26, 60fps recording). Keep the board generously wide and pin it to the window's right.
        let tall: CGFloat = 3000, wide: CGFloat = 1200
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: boxWidth, height: 120))
        holder.wantsLayer = true
        holder.layer?.masksToBounds = true
        host.frame = NSRect(x: boxWidth - wide, y: 120 - tall, width: wide, height: tall)
        host.autoresizingMask = [.minXMargin, .minYMargin] // Stays pinned to the top right, size unchanged
        holder.addSubview(host)
        p.contentView = holder
        // Always on screen, and it moves when you grab an empty spot and drag. The moved position is remembered, and a double click returns it to the top right.
        panel = p
        NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: p, queue: .main) { [weak self] _ in
            self?.userMoved()
        }
        // When the boxes overflow the screen, scroll them with the wheel · trackpad. Over a box's own scroll (long text, report list, memos), that one comes first.
        NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] e in
            guard let self, e.window === self.panel,
                  self.wheel(at: e.locationInWindow, dy: e.scrollingDeltaY, precise: e.hasPreciseScrollingDeltas) else { return e }
            return nil
        }
        // Background dragging doesn't work in a SwiftUI window: follow the mouse directly to move the window (button clicks pass through as is)
        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
            guard let self, let p = self.panel, e.window === p else { return e }
            switch e.type {
            case .leftMouseDown:
                // It can be moved even with the chat box open. A press inside the input field is text selection, so it isn't treated as a drag.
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
                // So buttons aren't pressed after a drag. The height from the new position to the bottom of the screen has changed, so fit it again
                if self.dragged { self.dragged = false; self.place(); return nil }
            }
            return e
        }
        if controlPath != nil { state.mini = true; fadeIn() } // So it's visible while idle too (as a small box)
        watchEsc()
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            if self?.escape(e) == true { return nil }
            // ⌘V etc.: the app has no key window, so AppKit doesn't deliver them to the input field. Handle them directly here.
            if let p = self?.panel as? KeyPanel, e.window === p, p.editShortcut(e) { return nil }
            return e
        }
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.pollControl() }
        // Needs-review count (aide 10.51): if the command center is off, leave it at 0 and don't show the number
        pollMyTurn()
        Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in self?.pollMyTurn() }
    }

    // esc: close the chat and return to the circle wearing the gat. Even while looking at another app (a global key received through Accessibility permission)
    private func escape(_ e: NSEvent) -> Bool {
        guard e.keyCode == 53, panel?.isVisible == true, !state.mini || state.writing else { return false }
        DispatchQueue.main.async { self.closeChat() }
        return true
    }
    private var escMonitor: Any?
    /// Made again when the Accessibility switch turns on: one made before that hears no key from other apps
    func watchEsc() {
        guard panel != nil else { return }
        if let m = escMonitor { NSEvent.removeMonitor(m) }
        escMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] e in _ = self?.escape(e) }
    }
    /// The first run's "press Escape": the card is open to be clicked. It never takes the keyboard by itself; Escape is
    /// heard from any app (watchEsc)
    func standReady() {
        guard panel != nil, !away else { return }
        state.mini = false
        hideWork?.cancel()
        fadeIn(); place()
    }

    /// A Mac notification shows at the top right of the screen, above every window: the card steps down below it
    private let escDrop: CGFloat = 130
    func escStep(_ on: Bool) {
        guard panel != nil, state.escCard != on else { return }
        state.escCard = on
        place()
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

    /// Pressing "Needs review N": move the open command center tab to the task board (src/open-cc.ts boardLink). If Aide doesn't respond, open a new tab
    func openBoard(kept: Bool = false) {   // kept: when "보관 N개" (N kept) comes in, to that bundle's spot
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

    /// Always kept on screen: instead of hiding, it stays where it is (demo and check modes hide it as before)
    private var alwaysOn: Bool { controlPath != nil }

    // Where the user moved it: the distance from the screen's top-right corner to the window's top-right corner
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
        anchor = CGPoint(x: p.frame.maxX - v.maxX, y: p.frame.maxY - v.maxY + (state.escCard ? escDrop : 0))
    }

    /// Pencil: opens the writing box. To type, the window has to receive the keyboard (it does not bring the app to the front)
    func openWrite(quiet: Bool = true) {
        // Starting to write = Aide stops talking, just like pressing command
        if quiet {
            var q = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/quiet")!)
            q.httpMethod = "POST"
            URLSession.shared.dataTask(with: q).resume()
        }
        emit(["event": "opened"])   // Aide is open again (the first run's closing step)
        state.writing = true
        state.mini = false
        hideWork?.cancel()
        fadeIn(); place()
        panel?.makeKey()
        state.focusTick += 1
        // If the box is just unfolding, there is no input field yet: place the cursor once more after it has unfolded
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.panel?.makeKey(); self?.state.focusTick += 1
        }
    }

    /// Clicked the input field to start writing: it does not collapse, and dragging selects text instead of moving the window
    func inputFocused() {
        state.writing = true
        hideWork?.cancel()
    }

    func relayout() { place() }

    /// One wheel movement (the spot inside the window and the amount moved). true if it scrolled the boxes, otherwise pass it on as is to the view that was receiving it.
    func wheel(at point: NSPoint, dy: CGFloat, precise: Bool) -> Bool {
        // When only the small circle or the recording line is showing, there is no box to scroll (even if the last size remains)
        guard state.spot.over, !state.compact, state.writing || !state.mini, let c = panel?.contentView else { return false }
        let hit = c.hitTest(c.convert(point, from: nil))
        if hit is NSScrollView || hit?.enclosingScrollView != nil { return false }
        state.spot.scroll(by: -dy * (precise ? 1 : 16))
        return true
    }

    // MARK: Collapsing
    /// Newly created cards start unfolded: only numbers seen for the first time go into userOpen (BoxScroll.swift newCards)
    private func openNew(_ ids: [String]) {
        var (fresh, seen) = newCards(ids, seen: UserDefaults.standard.stringArray(forKey: "aide.box.seen"))
        // an example card of the first run is new whenever it comes back, also on a Mac that has seen the walk before
        fresh += ids.filter { id in id.hasPrefix("example-") && !fresh.contains(id) && !state.roles.contains { $0.id == id } }
        UserDefaults.standard.set(seen, forKey: "aide.box.seen")
        if !fresh.isEmpty { state.userOpen.formUnion(fresh) }
    }

    /// Clear the collapse and expand marks of boxes that are gone and boxes whose state has changed
    private func syncFolds() {
        let ids = Set(state.roles.map(\.id))
        if let k = state.keptFolds, !ids.isEmpty { // First time after restarting: expanded and collapsed exactly as before it was turned off
            state.keptFolds = nil
            state.userOpen.formUnion(k.open.intersection(ids))
            for (id, st) in k.minimized where ids.contains(id) { state.minimized[id] = st }
        }
        if !state.userOpen.isSubset(of: ids) { state.userOpen.formIntersection(ids) }
        let kept = state.minimized.filter { id, st in state.roles.contains { $0.id == id && $0.state == st } }
        if kept != state.minimized { state.minimized = kept; relayout() }
    }

    /// Links in the activity line: web addresses open in the default browser, files are shown in Finder
    func openLink(_ link: String) {
        if link.hasPrefix("http"), let u = URL(string: link) { NSWorkspace.shared.open(u); return }
        let path = (link as NSString).expandingTildeInPath
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    /// Edit one memo line (delete it if the text is empty). The screen changes right away, and the Aide server edits the file.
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
            // When one is deleted, the memos after it each move up one place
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

    /// Show a finished tool line briefly, then let it disappear
    private func scheduleFlashes() {
        for a in state.activity where a.kind != "memory" && a.state == "done" && !state.flashGone.contains(a.id) && !flashTimers.contains(a.id) {
            flashTimers.insert(a.id)
            let id = a.id, at = state.turnAt
            // Even if they finish all at once, they show one by one in turn for 4 seconds each and pass (time to read)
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

    // ---------- Line for the screen Aide saw ----------
    private var lastPointerAt: Double = 0
    private var shotCollapse: DispatchWorkItem?
    private var shotHover = false
    private var shotPinned = false   // If the user expanded it themselves, it does not collapse on its own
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
        if !fresh.isEmpty && !shotPinned && !state.shotKeep { scheduleShotCollapse() }
    }
    private func scheduleShotCollapse() {
        shotCollapse?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.shotHover { self.scheduleShotCollapse(); return } // If being viewed, wait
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

    /// Deeper: open this conversation in the Aide tab of the command center (tool inputs and results, all memories used, time, tokens)
    /// Speed button: 1.0 → 1.2 → … → 2.0 → 1.0. It speaks at that speed from the next sentence.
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
        // Aide moves the open command center tab to "now" (src/open-cc.ts). If Aide does not answer, open it in a new tab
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

    /// Close the chat (esc): if listening, discard the recording, clear away the half-written text and past words, and collapse into the circle wearing the hat.
    /// If it is talking, stop the speech. Leave what Aide was doing as is, and when the answer comes, it expands again.
    func closeChat() {
        if fnDown { cancelled() }
        // If it is talking, stop the speech too (what it was doing stays as is)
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
        emit(["event": "closed"])   // the first run's "press Escape" step ends on this
    }

    func closeWrite() {
        state.writing = false
        state.draft = ""
        if state.mode == "idle" { state.mini = true }
        place()
        panel?.resignKey()
    }

    /// Sending written text = saying those words to Aide (the same path as the command center popup button)
    func sendDraft() {
        let text = state.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        // Send while listening: if there is no written text, send what was said; if there is, discard the recording and send the text.
        // (If only the text is sent with recording left on, even the sound of Aide's answer gets recorded and goes into my box)
        if fnDown {
            // Send was pressed, so it gets sent (even if the recording was turned on with the mic button, it does not go through the input field)
            if text.isEmpty { talkByClick = false; released(); return }
            discardRecording()
        }
        guard !text.isEmpty else {
            // Do not send empty input to Aide
            state.notice = L.t("입력된 내용이 없어요.", "Nothing to send.")
            place()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                guard let self, self.state.notice != nil else { return }
                self.state.notice = nil; self.place()
            }
            return
        }
        state.notice = nil
        state.draft = "" // Leave the input field open as is (so you can keep writing)
        sendText(text)
    }

    /// Expand and collapse the Claude Code usage section. Read anew each time it is expanded (anything read within 30 seconds stays as is)
    func toggleUsage() {
        withAnimation(smooth) { state.usageOpen.toggle() }
        relayout()
        guard state.usageOpen, !state.usageLoading, state.usageAt.map({ Date().timeIntervalSince($0) > 30 }) ?? true else { return }
        state.usageLoading = true
        ClaudeUsage.fetch { rows in
            DispatchQueue.main.async { [self] in
                state.usageLoading = false
                // If it could not be read, do not leave the old numbers as if they were current
                withAnimation(smooth) { state.usage = rows; state.usageAt = rows == nil ? nil : Date() }
                relayout()
            }
        }
    }

    /// Send a few words to Aide (typing, picking from a list, and quick reply buttons take the same path).
    /// If this is after Aide asked about an application form field, send it with a note that it is the answer for that field.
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

    /// Briefly show a one-line notice below the input line (e.g. no sound is coming in from the microphone)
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

    /// Mic button on the input line: press to listen, press once more to put the dictated text into the input field (it is not sent).
    func micButton() {
        if fnDown { released() } else { pressed(byClick: true) }
    }

    /// Put the dictated text into the input field (if there is half-written text, append it after). Place the cursor so it can be fixed or sent right away.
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
        // Put the cursor at the end of the text. When the input field newly gets the cursor, the whole text gets selected, so typing even one character erases all the dictated text.
        for delay in [0.2, 0.45] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                _ = self?.panel?.firstResponder?.tryToPerform(#selector(NSResponder.moveToEndOfDocument(_:)), with: nil)
            }
        }
    }

    /// Talk button: same as pressing right command. Pressing once more is the same as releasing it.
    func toggleTalk() {
        if fnDown { released() } else { pressed() }
    }

    func resetPosition() {
        anchor = nil
        place(immediate: true)
    }

    private func fadeOut() {
        if alwaysOn {
            // Instead of hiding: clear away the box with my past words and leave only the Aide box
            // If there is half-written text, do not collapse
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

    // Content size in the current state (after the animation has finished)
    private func contentSize() -> NSSize {
        let t0 = Date()
        defer { took("measure box", since: t0) }
        return NSHostingView(rootView: OverlayView(s: state)).fittingSize
    }

    // Placed at the top right of the stage screen (Stage.swift).
    // When the content grows, enlarge the window right away (the content is pinned to the top, so the SwiftUI animation shows as is),
    // and when it shrinks, reduce it after the animation finishes (reducing it first cuts off the collapsing list).
    private var placedScreen = ""
    private func place(immediate: Bool = false) {
        guard let p = panel else { return }
        var size = contentSize()
        guard let screen = stageScreen() else { return }
        let v = screen.visibleFrame
        // Report by event which screen it appeared on (only when the screen changes). The rehearsal checker reads it.
        if screen.localizedName != placedScreen {
            placedScreen = screen.localizedName
            emit(["event": "placed", "screen": screen.localizedName])
        }
        // Default: top right. If moved, anchored on the top-right corner of that spot (the corner stays even when the content grows)
        let a = anchor ?? CGPoint(x: -16, y: -12)
        // The top (input box) is always in the same place: if the content overflows below the screen, do not push the window up.
        // First try collapsing the memo box, and if it still overflows, the window goes only to the bottom of the screen and the boxes below Aide scroll.
        let top = min(v.maxY + a.y, v.maxY) - (state.escCard ? escDrop : 0)
        // Height available to the boxes below Aide (if the recording line is above, subtract that much). If they overflow, only that part scrolls.
        let room = top - v.minY - (state.rec.map { NSHostingView(rootView: RecBar(rec: $0)).fittingSize.height + boxGap } ?? 0)
        if state.room != room { state.room = room }
        if size.height > top - v.minY {
            let open = state.activity.filter { !$0.notes.isEmpty && !state.expanded.contains($0.id) }
            if !open.isEmpty { open.forEach { state.expanded.insert($0.id) }; size = contentSize() }
            size.height = min(size.height, top - v.minY)
        }
        // Window position for the given size, anchored on the top-right corner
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
        // If the position changes (moved, another screen), right away regardless of size
        if immediate || !p.isVisible || frame.maxX != cur.maxX || frame.maxY != cur.maxY {
            if frame != cur { setTo(frame) }
        } else if frame.width > cur.width || frame.height > cur.height {
            // If either side grows: enlarge right away to the larger of the two sizes (width and height separately), then fit it after the animation finishes.
            // Small circle (100×94) → input box (414×79) gets wider while getting shorter. Before, this was seen as "shrinking" and waited 0.36 seconds,
            // and meanwhile the small window showed only the rightmost 100pt of the new box: a white rectangle flashed (2026-11-26, user's screen photo).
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
        // Refit the shadow to the shape that changed during the animation
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak p] in p?.invalidateShadow() }
    }

    /// Stop on a role box: stops only that role
    /// Button on a role box: bring that task's tab to the front in the dedicated Chrome (log in, open tab)
    func requestOpenRole(_ id: String) {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/role/open?task=\(id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id)")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
    }

    /// "Not this" on the shortcut line: stop the shortcut, and Aide (main) judges the same words again
    func requestUndoShortcut() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/shortcut/undo")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
        withAnimation(smooth) { state.shortcut = nil }
        relayout()
    }

    /// The ✕ on the "continuing" chip: the next words are not an answer to the previous question but new words
    func requestContinueOff() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/continue/off")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
        withAnimation(smooth) { state.continuing = nil }
        relayout()
    }

    /// The ✕ on a box: that task will not be done (/api/role/open?task=close:…)
    func requestCloseRole(_ id: String) { requestOpenRole("close:\(id)") }

    func requestStopRole(_ id: String) {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/stop?task=\(id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id)")!)
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req).resume()
    }

    /// Red abort button on the restart progress box (until it saves)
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

    /// Finish on the recording line = saying "stop recording" to Aide (the same path as the popup button)
    func requestRecStop() {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:8820/api/hear")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": "stop recording"])
        URLSession.shared.dataTask(with: req).resume()
    }

    /// How much of the past conversation traces to clear when the helper changes things directly
    enum Clear {
        case none
        /// Starting to speak anew (talk key): clear the memory records, and clear only lists that have already been picked from.
        /// A list still being picked from has to stay so it is visible while saying "number 1".
        case utterance
        /// Stop, startup notice: clears both the list and the memory records
        case all
    }

    /// State the helper changes directly (a path other than ui.json)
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

    /// Applies one chunk of ui.json (the demo uses the same path).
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
        // 🎤 in a free-text field: turns listening on if talk is a new time (a value more than 5 seconds old was left over from restarting the helper, so it is ignored)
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
                // Unfolds every time the stage changes (even if folded into the small circle): so it is always visible that it started and how far it has got
                let moved = state.restart?.now?.key != restartItem?.now?.key || (restartItem?.over ?? false) != (state.restart?.over ?? false)
                withAnimation(smooth) { state.restart = restartItem }
                if moved && restartItem != nil { state.mini = false; state.compact = false; fadeIn() }
                relayout()
            }
            if state.resume != resumeItem {
                // Right after launch it is a small circle: if it starts resuming or could not resume, unfold the box (only once. If the user closes it, leave it closed)
                let starts = !(resumeItem?.going.isEmpty ?? true) && (state.resume?.going.isEmpty ?? true)
                let lost = (resumeItem?.failed ?? false) && !(state.resume?.failed ?? false)
                withAnimation(smooth) { state.resume = resumeItem }
                if starts || lost { state.mini = false; fadeIn() }
                relayout()
            }
            if state.inbox != inboxItem { withAnimation(smooth) { state.inbox = inboxItem }; relayout() }
            if state.offers != offerItems { withAnimation(smooth) { state.offers = offerItems }; relayout() }
            if state.sayBy != sayBy { state.sayBy = sayBy }
            // The card being read unfolds and folds: the window size is redone too
            let reading = obj["reading"] as? String
            if state.reading != reading { withAnimation(smooth) { state.reading = reading }; relayout() }
            let parked = (obj["parked"] as? NSNumber)?.intValue ?? 0
            if state.parked != parked { withAnimation(smooth) { state.parked = parked }; relayout() }
            openNew(roleItems.map(\.id))
            if state.roles != roleItems {
                // Changes that alter the box height (question · answer) also recalculate the window size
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
            // the first run's black fish step: what Aide saw stays open, with its time
            let keep = (obj["shotKeep"] as? Bool) ?? false
            if state.shotKeep != keep { state.shotKeep = keep; if keep { shotCollapse?.cancel() } }
            let shot = obj["shot"] as? String
            if state.shot != shot { state.shot = shot }
            // Screens: when a new one arrives, unfold it for 3 seconds to show it, then fold
            let shotList = ((obj["shots"] as? [Any]) ?? []).compactMap { $0 as? String }
            if shotList != state.shots { setShots(shotList) }
            // Click on the screen: move the black cursor to that spot (only when it is a new time)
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
                if opened, list != nil { showBox("list") } // The list has to be visible for the user to say "number 1"
            }
            let ask = (obj["ask"] as? [String: Any])?["field"] as? String
            if state.askField != ask { state.askField = ask }
            let picks = (obj["picks"] as? [String]) ?? []
            if state.picks != picks { state.picks = picks }
            let asks = (obj["asks"] as? Bool) ?? false
            if state.asks != asks { state.asks = asks; relayout() }
            if state.receipt != receipt { state.receipt = receipt }
            if state.steps != steps { state.steps = steps }
            if tAt != state.turnAt { state.turnAt = tAt; state.expanded = []; state.activityHidden = false; state.flashGone = []; state.replyOpen = false; state.heardOpen = false; } // On a new utterance, reset unfolded/hidden state (the role box's history stays)
            // So that a note being edited is not overwritten with the server's old content, keep the screen's side if it is the same list of notes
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
            // While listening (key held down or talk mode), don't overwrite with the server's state: updates sent by a role working in the background
            // changed the listening screen to "thinking" and covered the words being spoken with earlier words (2026-12-03)
            // A "listening" read late, after release, is also dropped: the box went back to its listening shape and the Aide box folded and unfolded (2026-12-07).
            // The demo (no controlPath) shows "listening" without a microphone.
            let lateListening = controlPath != nil && !fnDown && mode == "listening"
            if !(fnDown && mode != "listening") && !lateListening {
                setNow(mode: mode, heard: heard, reply: reply, tool: tool, recChanged: recChanged)
            }
            // Text dictated with the microphone button: if it is a new time, put it in the input field (a value more than 5 seconds old was left over from restarting the helper, so it is ignored)
            if let d = obj["dictated"] as? [String: Any], let at = (d["at"] as? NSNumber)?.doubleValue, at != lastDictated {
                let fresh = lastDictated != 0 || Date().timeIntervalSince1970 * 1000 - at < 5000
                lastDictated = at
                if fresh, let text = d["text"] as? String { putDraft(text) }
            }
        }
    }

    /// If the boxes are overflowing and scrolling, moves so this box is visible. Does not move if the mouse is over a box
    /// (what the user is about to look at or press must not move under them).
    private func showBox(_ id: String) {
        // After the animation of the box appearing and growing (0.3 seconds) ends, move only as much as needed to be visible
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.32) { [weak self] in
            guard let self else { return }
            if let p = self.panel, p.isVisible, p.frame.contains(NSEvent.mouseLocation) { return }
            self.state.spot.show(id)
        }
    }

    private func setNow(mode: String, heard: String?, reply: String?, tool: String?, recChanged: Bool = false) {
        // If recording changes when not speaking and after the whole answer has been shown: start → show as a small line, end → hide soon
        if mode == "idle", recChanged, state.compact || panel?.isVisible != true {
            hideWork?.cancel()
            state.mode = mode
            if state.rec != nil { state.compact = true; fadeIn(); place() }
            else { let w = DispatchWorkItem { [weak self] in self?.fadeOut() }; hideWork = w; DispatchQueue.main.asyncAfter(deadline: .now() + 2.5, execute: w) }
            return
        }
        hideWork?.cancel()
        // The user started speaking or a new utterance was sent: end paging back (Aide's new utterances are ended by SaidLog.add)
        if mode == "listening" || (heard.map { !$0.isEmpty && $0 != state.heard } ?? false) { state.saidLog.release() }
        state.mode = mode
        if mode == "listening" { if state.talkSince == nil { state.talkSince = Date() } }
        else if state.talkSince != nil { state.talkSince = nil }
        // Sent words are not erased while Aide is working (when the server briefly sent an empty value, my field disappeared and reappeared)
        if let heard, !(heard.isEmpty && ["thinking", "speaking", "working", "tool"].contains(mode) && !state.heard.isEmpty) { state.heard = heard }
        if let reply { state.reply = reply }
        if let tool { state.tool = tool }
        if mode == "idle" || mode == "listening" { if tool == nil { state.tool = "" } }
        if mode == "idle" {
            // Does not disappear on its own (2026-12-03, reason: it turned off a few seconds after "Shall I apply?"). Close with X or esc.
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


/// One line for a finished task inside the Aide box: "waiting for answer · N reports". Reports are shown in one place only, the card, which has "Listen now · Skip"
/// (2026-12-09, it had been showing twice, in the box list and in the card).
struct InboxBar: View {
    let inbox: InboxInfo?
    var waiting: [String] = []   // Names of the roles waiting for an answer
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

/// "Resuming · task name" (src/resume.ts view.going). If there is one, that single line (up to two lines); if several, one per line under the count.
/// Restart stage box (D59). Finished stages are checked, the current stage is bold + seconds remaining (if known) + bar, remaining stages are faded.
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
                if st.state == "now" && (st.key != "drain" || info.est != nil) { // Role wrap-up gets a bar only when there is a time measured last time (otherwise "M of N roles done" and the maximum seconds show progress)
                    RestartBar(info: info).padding(.leading, 21).padding(.top, 1)
                }
            }
            // Speech during a restart: it is received and held until shutdown, and cannot be heard during the few seconds it is off (D73)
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
    /// Seconds remaining: only when the end time is known (until, or est based on the time measured last time). Recounted every second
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

/// Bar: if the end time is known it fills accordingly (stops at 95% and waits); if not, a short stroke of ink moves left and right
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

/// Interrupted task lines inside the Aide box. 2026-12-06, reason: what was interrupted is what matters, yet it was cut off at seven characters.
/// So under "N interrupted tasks", "role · goal" is placed one per line at full width (up to two lines), with the two buttons below on the right.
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

/// Role button inside the Aide box. Pressing it calls that role again to continue.
/// 2026-12-06, reason: eye icon + "PM · name." didn't get the meaning across → no icon, say in words who does what ("Show what Designer changed").
struct OfferButtons: View {
    let offers: [RoleOffer]
    var pack: String? = nil
    /// Button text
    static func text(_ o: RoleOffer) -> String {
        guard !o.role.isEmpty else { return o.label }
        let who = roleName(o.role)
        let ga = who.uppercased() == "PM" ? "\(who)이" : "\(who)가"
        return L.t("\(ga) 이어서 하기: \(o.label)", "\(who) goes on: \(o.label)")
    }
    var body: some View {
        // One line if everything fits on one line, otherwise one per line (so the text isn't cut off into "PM continues…")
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

/// Number needing review on the task board (2026-12-09, aide 10.51): things a person has to answer or check. Pressing it opens the command center task board.
/// The black background is the color of 'what is waiting for me' (ink).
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
