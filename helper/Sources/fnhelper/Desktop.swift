// Control of the whole desktop (outside the browser). Fnhelper must have the Accessibility permission.
//   fnhelper --desktop '{"op":"elements","app":"Claude"}'        list of buttons/input fields/links of the front app (or a given app)
//   fnhelper --desktop '{"op":"click","x":100,"y":200}'          click at screen coordinates (global coordinates, from the top left)
//   fnhelper --desktop '{"op":"scroll","x":..,"y":..,"dy":-5}'   scroll (negative dy = down)
//   fnhelper --desktop '{"op":"type","text":"hello"}'            type text (by pasting; with mode:"keys", one character at a time)
//   fnhelper --desktop '{"op":"key","keys":"cmd+l"}'             keyboard shortcut / special key
import AppKit
import ApplicationServices

private func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}

private func frame(_ el: AXUIElement) -> CGRect? {
    guard let p = attr(el, kAXPositionAttribute), let s = attr(el, kAXSizeAttribute) else { return nil }
    var pt = CGPoint.zero, sz = CGSize.zero
    AXValueGetValue(p as! AXValue, .cgPoint, &pt)
    AXValueGetValue(s as! AXValue, .cgSize, &sz)
    return CGRect(origin: pt, size: sz)
}

private let ACTIONABLE: Set<String> = [
    "AXButton", "AXLink", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
    "AXMenuButton", "AXMenuItem", "AXTab", "AXComboBox", "AXSearchField", "AXSlider", "AXDisclosureTriangle",
    "AXCell", "AXRow", "AXImage", "AXStaticText",
]

private func label(_ el: AXUIElement) -> String {
    for k in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute, kAXValueAttribute] {
        if let s = attr(el, k) as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return String(s.prefix(80))
        }
    }
    return ""
}

private func collect(_ el: AXUIElement, depth: Int, out: inout [[String: Any]], screen: CGRect) {
    if out.count >= 200 || depth > 40 { return }
    let role = attr(el, kAXRoleAttribute) as? String ?? ""
    if ACTIONABLE.contains(role), let f = frame(el), f.width > 2, f.height > 2, screen.intersects(f) {
        let name = label(el)
        // Unnamed text/images/rows only make the list longer, so they are left out
        if !(name.isEmpty && ["AXStaticText", "AXImage", "AXRow", "AXCell"].contains(role)) {
            out.append(["role": role.replacingOccurrences(of: "AX", with: ""), "name": name,
                        "x": Int(f.midX), "y": Int(f.midY), "w": Int(f.width), "h": Int(f.height)])
        }
    }
    if let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] {
        for k in kids { collect(k, depth: depth + 1, out: &out, screen: screen) }
    }
}

private func runningApp(_ name: String?) -> NSRunningApplication? {
    if let name, !name.isEmpty {
        let n = name.lowercased()
        return NSWorkspace.shared.runningApplications.first { ($0.localizedName ?? "").lowercased() == n }
            ?? NSWorkspace.shared.runningApplications.first { ($0.localizedName ?? "").lowercased().contains(n) }
    }
    return NSWorkspace.shared.frontmostApplication
}

private func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: button)?.post(tap: .cghidEventTap)
}

private let KEYCODES: [String: CGKeyCode] = [
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
    "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26,
    "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    ",": 43, ".": 47, "/": 44, "-": 27, "=": 24, "[": 33, "]": 30,
]

private func pressKeys(_ combo: String) -> Bool {
    var flags = CGEventFlags()
    var key: CGKeyCode?
    for part in combo.lowercased().split(separator: "+").map({ $0.trimmingCharacters(in: .whitespaces) }) {
        switch part {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option", "opt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: key = KEYCODES[part]
        }
    }
    guard let k = key else { return false }
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: k, keyDown: down)
        e?.flags = flags
        e?.post(tap: .cghidEventTap)
        usleep(8000)
    }
    return true
}

/// Same method as Wispr Flow: put the text on the clipboard, press cmd+v, then restore the original clipboard, formats included.
/// Text goes in reliably even in Electron apps (ChatGPT, Claude) and with the Korean input method.
private func pasteText(_ text: String) -> Bool {
    let pb = NSPasteboard.general
    // 1. Save the original clipboard with all its formats as they are
    let saved: [[NSPasteboard.PasteboardType: Data]] = (pb.pasteboardItems ?? []).map { item in
        var d: [NSPasteboard.PasteboardType: Data] = [:]
        for t in item.types { if let v = item.data(forType: t) { d[t] = v } }
        return d
    }
    // 2. Put in the text (marked so that clipboard managers do not record it)
    pb.clearContents()
    let item = NSPasteboardItem()
    item.setString(text, forType: .string)
    item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
    item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
    guard pb.writeObjects([item]) else { return false }
    let ours = pb.changeCount
    // 3. cmd+v
    guard pressKeys("cmd+v") else { return false }
    // 4. Restore after giving the app time to read. If the user copied something new in the meantime, do not overwrite it.
    usleep(UInt32(min(1_500_000, 250_000 + text.count * 200)))
    if pb.changeCount == ours {
        pb.clearContents()
        let items = saved.map { d -> NSPasteboardItem in
            let it = NSPasteboardItem()
            for (t, v) in d { it.setData(v, forType: t) }
            return it
        }
        if !items.isEmpty { pb.writeObjects(items) }
    }
    return true
}

/// Fallback: when pasting does not work, send the text one character at a time as Unicode key events.
private func typeText(_ text: String) {
    // Puts in the characters as they are, regardless of the keyboard layout (language)
    for chunk in Array(text).chunked(1) {
        let s = Array(String(chunk).utf16)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            e?.keyboardSetUnicodeString(stringLength: s.count, unicodeString: s)
            e?.post(tap: .cghidEventTap)
        }
        usleep(4000)
    }
}

extension Array {
    func chunked(_ n: Int) -> [[Element]] { stride(from: 0, to: count, by: n).map { Array(self[$0..<Swift.min($0 + n, count)]) } }
}

func runDesktop(_ json: String) {
    guard let data = json.data(using: .utf8), let cmd = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let op = cmd["op"] as? String
    else { emit(["event": "desktop", "error": "bad command"]); exit(1) }
    let num = { (k: String) -> Double? in (cmd[k] as? NSNumber)?.doubleValue }
    // a silent check, never the one that makes macOS ask (only "Show me the switch" does, Perms.swift). "consent" needs none.
    guard op == "consent" || AXIsProcessTrusted() else { emit(["event": "desktop", "error": "accessibility_permission"]); exit(2) }

    switch op {
    case "elements":
        guard let app = runningApp(cmd["app"] as? String) else { emit(["event": "desktop", "error": "app not running"]); exit(1) }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        var out: [[String: Any]] = []
        // Only the part visible on screen (the union of all screens)
        let all = NSScreen.screens.reduce(CGRect.null) { $0.union($1.frame) }
        let screenTL = CGRect(x: all.minX, y: 0, width: all.width, height: all.height * 2) // A generous range in global coordinates (top-based)
        if let wins = attr(ax, kAXWindowsAttribute) as? [AXUIElement] {
            for w in wins.prefix(3) { collect(w, depth: 0, out: &out, screen: screenTL) }
        }
        emit(["event": "desktop", "app": app.localizedName ?? "", "elements": out])
    case "click":
        guard let x = num("x"), let y = num("y") else { emit(["event": "desktop", "error": "need x,y"]); exit(1) }
        let p = CGPoint(x: x, y: y)
        let double = (cmd["double"] as? Bool) == true
        let right = (cmd["right"] as? Bool) == true
        // After clicking, puts the cursor back where it was: the mouse the user was using is only borrowed for a moment (for a right click it is left there, since a menu opens)
        let home = CGEvent(source: nil)?.location
        mouse(.mouseMoved, p); usleep(30000)
        defer { if !right, let h = home { usleep(60000); CGWarpMouseCursorPosition(h); CGAssociateMouseAndMouseCursorPosition(1) } }
        for i in 0..<(double ? 2 : 1) {
            let down = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseDown : .leftMouseDown, mouseCursorPosition: p, mouseButton: right ? .right : .left)
            down?.setIntegerValueField(.mouseEventClickState, value: Int64(i + 1))
            down?.post(tap: .cghidEventTap); usleep(20000)
            let up = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseUp : .leftMouseUp, mouseCursorPosition: p, mouseButton: right ? .right : .left)
            up?.setIntegerValueField(.mouseEventClickState, value: Int64(i + 1))
            up?.post(tap: .cghidEventTap); usleep(40000)
        }
        emit(["event": "desktop", "ok": true])
    case "scroll":
        if let x = num("x"), let y = num("y") { mouse(.mouseMoved, CGPoint(x: x, y: y)); usleep(30000) }
        let dy = Int32(num("dy") ?? -5), dx = Int32(num("dx") ?? 0)
        for _ in 0..<abs(dy == 0 ? 1 : dy) {
            CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: dy == 0 ? 0 : (dy > 0 ? 3 : -3), wheel2: dx, wheel3: 0)?.post(tap: .cghidEventTap)
            usleep(15000)
        }
        emit(["event": "desktop", "ok": true])
    case "type":
        let text = cmd["text"] as? String ?? ""
        if (cmd["mode"] as? String) == "keys" || !pasteText(text) { typeText(text) }
        emit(["event": "desktop", "ok": true])
    case "key":
        let ok = pressKeys(cmd["keys"] as? String ?? "")
        emit(ok ? ["event": "desktop", "ok": true] : ["event": "desktop", "error": "unknown key"])
    case "front_tab":
        // If the frontmost app is a browser, the address and title of the current tab (AXURL of the web area in the accessibility tree)
        let pick = (cmd["pid"] as? NSNumber).flatMap { NSRunningApplication(processIdentifier: pid_t($0.intValue)) }
        guard let app = pick ?? NSWorkspace.shared.frontmostApplication else { emit(["event": "desktop", "error": "no front app"]); exit(1) }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        // Chrome and Electron-based apps build the accessibility tree of web content only when this value is turned on
        AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        var url = "", title = "", text = ""
        var webArea: AXUIElement?
        if let win = attr(ax, kAXFocusedWindowAttribute) as! AXUIElement? {
            title = (attr(win, kAXTitleAttribute) as? String) ?? ""
            var queue: [AXUIElement] = [win], seen = 0
            while !queue.isEmpty && seen < 4000 {
                let el = queue.removeFirst(); seen += 1
                if (attr(el, kAXRoleAttribute) as? String) == "AXWebArea" {
                    if let u = attr(el, kAXURLAttribute) { url = (u as? URL)?.absoluteString ?? (u as? NSURL)?.absoluteString ?? "\(u)" }
                    if !url.isEmpty { webArea = el; break }
                }
                if let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] { queue.append(contentsOf: kids) }
            }
        }
        // With text:true, also reads the body text of that tab (including off-screen parts, in accessibility tree order)
        if (cmd["text"] as? Bool) == true, let web = webArea {
            let limit = (cmd["max"] as? NSNumber)?.intValue ?? 15000
            var parts: [String] = [], total = 0, seen = 0
            func walk(_ el: AXUIElement, _ depth: Int) {
                if total >= limit || seen > 30000 || depth > 60 { return }
                seen += 1
                if (attr(el, kAXRoleAttribute) as? String) == "AXStaticText", let v = attr(el, kAXValueAttribute) as? String {
                    let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !t.isEmpty { parts.append(t); total += t.count + 1 }
                }
                if let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] { for k in kids { walk(k, depth + 1) } }
            }
            walk(web, 0)
            text = String(parts.joined(separator: "\n").prefix(limit))
        }
        emit(["event": "desktop", "app": app.localizedName ?? "", "bundle": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier), "url": url, "title": title, "text": text])
    case "read":
        readWindow(cmd)
    case "consent":
        // Would Aide's Apple Events to this app raise macOS's "allow Aide to control …?" dialog? Asked without showing it
        // (2026-12-04: a role scripted TextEdit to count what look had already read, and the dialog came up unannounced)
        let name = cmd["app"] as? String ?? ""
        guard let b = (cmd["bundle"] as? String) ?? runningApp(name)?.bundleIdentifier ?? bundleId(named: name) else {
            emit(["event": "desktop", "consent": "unknown", "why": "no such app"]); exit(0)
        }
        let target = NSAppleEventDescriptor(bundleIdentifier: b)
        let check = { target.aeDesc.map { AEDeterminePermissionToAutomateTarget($0, AEEventClass(typeWildCard), AEEventID(typeWildCard), false) } ?? OSStatus(-1) }
        var st = check()
        // macOS answers only for a running app, and a script starts the app before the dialog comes (System Events, Mail,
        // Calendar are usually not running). Started here first, hidden and in the background, so the answer is known; quit
        // again when the dialog would come.
        var started: NSRunningApplication?
        if st == -600, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: b) {
            let conf = NSWorkspace.OpenConfiguration(); conf.activates = false; conf.hides = true; conf.addsToRecentItems = false
            let sem = DispatchSemaphore(value: 0)
            NSWorkspace.shared.openApplication(at: url, configuration: conf) { a, _ in started = a; sem.signal() }
            _ = sem.wait(timeout: .now() + 5)
            for _ in 0..<20 where st == -600 { usleep(150_000); st = check() }
        }
        let v = st == noErr ? "granted" : st == -1744 ? "ask" : st == -1743 ? "denied" : st == -600 ? "not_running" : "unknown"
        if v == "ask", let a = started { a.terminate() }
        emit(["event": "desktop", "consent": v, "bundle": b, "status": Int(st), "started": started != nil])
    case "close":
        // close one window by its exact title (a window Aide or a test opened); the app's own close button, nothing else
        guard let p = (cmd["pid"] as? NSNumber)?.int32Value, let want = cmd["title"] as? String, !want.isEmpty else { emit(["event": "desktop", "error": "need pid, title"]); exit(1) }
        let ax = AXUIElementCreateApplication(p)
        var done = false
        for w in (attr(ax, kAXWindowsAttribute) as? [AnyObject] ?? []) where CFGetTypeID(w) == AXUIElementGetTypeID() {
            let win = w as! AXUIElement
            guard (attr(win, kAXTitleAttribute) as? String) == want, let b = attr(win, kAXCloseButtonAttribute), CFGetTypeID(b) == AXUIElementGetTypeID() else { continue }
            done = AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString) == .success
            break
        }
        emit(done ? ["event": "desktop", "ok": true] : ["event": "desktop", "error": "window not found"])
    default:
        emit(["event": "desktop", "error": "unknown op"])
    }
    exit(0)
}

// ---- read: an app's window as a person sees it, as text (2026-12-04) ------------------------------------------------------
// The user: "What a person can see, Aide must be able to see too" (every role, any screen). Chrome is read through Aide's own
// Chrome connection (src/look.ts); every other app the way a screen reader reads it: the accessibility tree of its window,
// top to bottom, only the part on screen (scope "all": the whole window). Read only: nothing is focused, clicked or scrolled.
// Tags match look.ts so a role reads both the same way: "# " heading, [버튼] (button), [칸] (field), [고르기] (select), [체크] (check), [탭] (tab) …
//   fnhelper --desktop '{"op":"read"}'                       the front app (under Aide's own box: the window right below it)
//   fnhelper --desktop '{"op":"read","pid":123,"max":40000,"scope":"all","budgetMs":1500}'

private let READ_ATTRS = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute,
                          kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute, "AXPlaceholderValue", kAXURLAttribute] as CFArray

private struct AXNode {
    let role: String, sub: String, title: String, desc: String, placeholder: String, url: String
    let value: AnyObject?
    let kids: [AXUIElement]
    let frame: CGRect?
}

private func isAXElement(_ v: AnyObject?) -> Bool { v != nil && CFGetTypeID(v!) == AXUIElementGetTypeID() }
private func axString(_ v: AnyObject?) -> String {
    guard let v else { return "" }
    if let s = v as? String { return s }
    if let a = v as? NSAttributedString { return a.string }
    if let u = v as? URL { return u.absoluteString }
    return ""
}
private func oneLine(_ s: String, _ n: Int = 400) -> String {
    String(s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(n))
}

private final class WindowReader {
    var lines: [String] = []
    var nodes = 0, webAreas = 0, webChars = 0
    var truncated = false
    var urls: [String] = []
    let maxNodes: Int, deadline: Date, visibleOnly: Bool, maxChars: Int
    var debug = false
    var roles: [String: Int] = [:]
    private var chars = 0
    private var lastText: (frame: CGRect, box: Int)? // the last plain text line: pieces of one visual line join it
    private var lastFrame: CGRect? // where the last line sits on screen (a switch on the same row belongs to it)
    private var boxSeq = 0
    init(maxNodes: Int, budget: TimeInterval, visibleOnly: Bool, maxChars: Int) {
        self.maxNodes = maxNodes; self.deadline = Date().addingTimeInterval(budget); self.visibleOnly = visibleOnly; self.maxChars = maxChars
    }

    private func out() -> Bool {
        if nodes >= maxNodes || Date() > deadline || chars > maxChars + 2000 { truncated = true; return true }
        return false
    }

    func get(_ el: AXUIElement) -> AXNode? {
        nodes += 1
        var raw: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(el, READ_ATTRS, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success,
              let vals = raw as? [AnyObject], vals.count == 10 else { return nil }
        let v: (Int) -> AnyObject? = { i in
            let x = vals[i]
            if CFGetTypeID(x) == AXValueGetTypeID(), AXValueGetType(x as! AXValue) == .axError { return nil }
            return x
        }
        var f: CGRect?
        if let p = v(6), let s = v(7), CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() {
            var pt = CGPoint.zero, sz = CGSize.zero
            AXValueGetValue(p as! AXValue, .cgPoint, &pt); AXValueGetValue(s as! AXValue, .cgSize, &sz)
            f = CGRect(origin: pt, size: sz)
        }
        let kids = (v(5) as? [AnyObject])?.filter { isAXElement($0) }.map { $0 as! AXUIElement } ?? []
        if debug { roles[axString(v(0)), default: 0] += 1 }
        return AXNode(role: axString(v(0)), sub: axString(v(1)), title: axString(v(2)), desc: axString(v(4)),
                      placeholder: axString(v(8)), url: axString(v(9)), value: v(3), kids: kids, frame: f)
    }

    private func push(_ s: String) {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return }
        lines.append(t); chars += t.count + 1; lastText = nil; lastFrame = nil
    }
    /// plain text: joins the previous text line when it sits in the same box on the same visual line (a link inside a sentence)
    private func text(_ s: String, _ f: CGRect?, box: Int) {
        let t = oneLine(s, 4000)
        if t.isEmpty { return }
        if let f, let last = lastText, last.box == box, !lines.isEmpty,
           f.minY < last.frame.maxY - 1, f.maxY > last.frame.minY + 1 {
            lines[lines.count - 1] += " " + t; chars += t.count + 1
            lastText = (last.frame.union(f), box); lastFrame = lastText!.frame; return
        }
        lines.append(t); chars += t.count + 1
        lastText = f.map { ($0, box) }; lastFrame = f
    }
    /// every bit of text under a node, one line (a heading, a link, a button without a name, a cell)
    private func inline(_ el: AXUIElement, _ n: AXNode, depth: Int = 0) -> String {
        if depth > 8 || out() { return "" }
        switch n.role {
        case "AXStaticText": return oneLine(axString(n.value).isEmpty ? (n.title.isEmpty ? n.desc : n.title) : axString(n.value))
        case "AXTextField", "AXSearchField", "AXComboBox":
            return n.sub == "AXSecureTextField" ? "" : oneLine(axString(n.value))
        case "AXImage": return ""
        case "AXCheckBox": // a switch in a row (System Settings' app list): its state is what the person sees
            let on = (n.value as? NSNumber).map { $0.intValue == 1 ? "[on]" : "[off]" } ?? ""
            return [oneLine(n.title.isEmpty ? n.desc : n.title), on].filter { !$0.isEmpty }.joined(separator: " ")
        default: break
        }
        var parts: [String] = []
        for k in n.kids.prefix(60) { if let kn = get(k) { let t = inline(k, kn, depth: depth + 1); if !t.isEmpty { parts.append(t) } } }
        if parts.isEmpty { return oneLine(n.title.isEmpty ? n.desc : n.title) }
        return oneLine(parts.joined(separator: " "))
    }
    private func label(_ n: AXNode) -> String { oneLine(!n.title.isEmpty ? n.title : !n.desc.isEmpty ? n.desc : n.placeholder, 120) }

    /// the part of a long text (a document, Terminal's whole scrollback) that is on screen, a little margin around it
    private func shown(_ el: AXUIElement, _ full: String) -> String {
        let ns = full as NSString
        guard visibleOnly, ns.length > 1500 else { return full }
        var rv: AnyObject?
        guard AXUIElementCopyAttributeValue(el, kAXVisibleCharacterRangeAttribute as CFString, &rv) == .success, let r = rv,
              CFGetTypeID(r) == AXValueGetTypeID() else { return String(full.suffix(6000)) }
        var range = CFRange()
        AXValueGetValue(r as! AXValue, .cfRange, &range)
        let lo = max(0, range.location - 200), hi = min(ns.length, range.location + range.length + 200)
        if hi <= lo { return String(full.suffix(6000)) }
        return ns.substring(with: NSRange(location: lo, length: hi - lo))
    }

    func walk(_ el: AXUIElement, clip: CGRect, box: Int, depth: Int = 0) {
        if depth > 80 || out() { return }
        guard let n = get(el) else { return }
        var clip = clip
        if visibleOnly, let f = n.frame, f.width > 0, f.height > 0 {
            if !f.intersects(clip) { return } // scrolled away or outside the window: not on screen
            // Chromium (Chrome, Electron) does not drop what is scrolled away: it squeezes it to a 2 pt strip at the edge of the
            // scroll area. Nothing under 3 pt can be read by a person (measured on Claude's sidebar, 2026-12-04)
            if f.width < 3 || f.height < 3 { return }
            if n.role == "AXScrollArea" || n.role == "AXWebArea" { clip = clip.intersection(f) }
        }
        let name = label(n)
        if debug, let f = n.frame, ["AXStaticText", "AXButton", "AXPopUpButton", "AXRow", "AXHeading"].contains(n.role) { lines.append("⟨\(Int(f.minX)),\(Int(f.minY)),\(Int(f.width)),\(Int(f.height)) clip \(Int(clip.minY))-\(Int(clip.maxY))⟩"); lastText = nil }
        switch n.role {
        case "AXStaticText":
            text(axString(n.value).isEmpty ? (n.title.isEmpty ? n.desc : n.title) : axString(n.value), n.frame, box: box)
        case "AXLink":
            let t = inline(el, n)
            text(t.isEmpty ? name : t, n.frame, box: box)
        case "AXHeading":
            let t = inline(el, n); if !t.isEmpty { push("# " + t) }
        case "AXTextArea":
            if n.sub == "AXSecureTextField" { return }
            let v = axString(n.value)
            if v.isEmpty { if !name.isEmpty { push("[field] " + name) }; return }
            for l in shown(el, v).split(separator: "\n", omittingEmptySubsequences: true) { push(String(l.prefix(2000))) }
        case "AXTextField", "AXSearchField", "AXComboBox":
            if n.sub == "AXSecureTextField" { if !name.isEmpty { push("[field] " + name) }; return } // a password is never read
            let v = oneLine(axString(n.value), 600)
            push(name.isEmpty ? (v.isEmpty ? "" : "[field] " + v) : v.isEmpty ? "[field] " + name : "[field] \(name): \(v)")
        case "AXButton", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXSlider", "AXIncrementor", "AXDisclosureTriangle":
            var t = name.isEmpty ? inline(el, n) : name
            // a whole card made clickable (a button with a short label of its own): what it says is on screen too
            if !name.isEmpty, n.role == "AXButton", n.kids.count > 1 { let inner = inline(el, n); if inner.count > name.count + 40 { t = name + ": " + inner } }
            if t.isEmpty {
                // a switch without a name on a settings row (System Settings): its state goes with the row's label
                if n.role == "AXCheckBox", let on = n.value as? NSNumber, let f = n.frame, let lf = lastFrame, !lines.isEmpty,
                   f.minY < lf.maxY + 6, f.maxY > lf.minY - 6 {
                    lines[lines.count - 1] += on.intValue == 1 ? " [on]" : " [off]"; lastText = nil
                }
                return
            }
            var tag = "button"
            switch n.role {
            case "AXPopUpButton", "AXMenuButton": tag = "Dropdown"; let v = axString(n.value); if !v.isEmpty && v != t { t += ": " + oneLine(v, 80) }
            case "AXCheckBox": tag = n.sub == "AXSwitch" ? "Switch" : "Checkbox"; if let on = n.value as? NSNumber { t += on.intValue == 1 ? " (on)" : " (off)" }
            case "AXRadioButton": tag = n.sub == "AXTabButton" ? "Tab" : "Radio"; if let on = n.value as? NSNumber, on.intValue == 1 { t += " (selected)" }
            case "AXSlider", "AXIncrementor": tag = "Slider"; if let v = n.value as? NSNumber { t += ": \(v)" }
            case "AXDisclosureTriangle": tag = "Expand"
            default: break
            }
            push("[\(tag)] \(t)")
        case "AXRow":
            // one line per row: a Finder file, a mail in a list, a setting
            var cells: [String] = []
            for k in n.kids.prefix(30) { if let kn = get(k) { let t = inline(k, kn); if !t.isEmpty { cells.append(t) } } }
            if !cells.isEmpty { push(String(cells.joined(separator: " · ").prefix(600))) }
        case "AXImage", "AXScrollBar", "AXValueIndicator", "AXMenuBar", "AXMenu", "AXGrowArea", "AXSplitter", "AXRuler", "AXBusyIndicator", "AXProgressIndicator", "AXApplication":
            return
        default:
            if n.role == "AXWebArea" {
                webAreas += 1
                if !n.url.isEmpty, !urls.contains(n.url) { urls.append(n.url); push("[Web page] " + n.url) }
            }
            boxSeq += 1
            let mine = boxSeq
            let before = chars
            var kids = n.kids
            // a long list or table (a folder of a thousand files): ask only for the rows on screen, not each row in turn
            if visibleOnly, ["AXOutline", "AXTable", "AXList", "AXGrid"].contains(n.role),
               let all = attr(el, kAXRowsAttribute) as? [AnyObject], all.count > 40,
               let shownRows = attr(el, kAXVisibleRowsAttribute) as? [AnyObject] {
                let rowSet = Set(all.filter { isAXElement($0) }.map { $0 as! AXUIElement })
                let shownSet = Set(shownRows.filter { isAXElement($0) }.map { $0 as! AXUIElement })
                kids = kids.filter { !rowSet.contains($0) || shownSet.contains($0) }
            }
            for k in kids { walk(k, clip: clip, box: mine, depth: depth + 1); if out() { break } }
            if n.role == "AXWebArea" { webChars += chars - before }
        }
    }
}

/// an installed app's bundle id by its name (for an app that is not running)
private func bundleId(named name: String) -> String? {
    if name.isEmpty { return nil }
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", "/System/Library/CoreServices", "\(home)/Applications"] {
        if let b = Bundle(path: "\(dir)/\(name).app")?.bundleIdentifier { return b }
    }
    // an app installed elsewhere (in a subfolder, Setapp): where Launch Services, which a script also asks, finds it
    if let p = NSWorkspace.shared.fullPath(forApplication: name), let b = Bundle(path: p)?.bundleIdentifier { return b }
    return nil
}

/// the app whose normal window is on top of the screen, skipping Aide's own (the box the user may be typing in)
private func topWindowApp(skip: (NSRunningApplication) -> Bool) -> NSRunningApplication? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard (w[kCGWindowLayer as String] as? Int) == 0, let pid = w[kCGWindowOwnerPID as String] as? Int32,
              let a = NSRunningApplication(processIdentifier: pid), a.activationPolicy == .regular, !skip(a) else { continue }
        if let b = w[kCGWindowBounds as String] as? [String: CGFloat], (b["Width"] ?? 0) < 80 || (b["Height"] ?? 0) < 80 { continue }
        return a
    }
    return nil
}

/// the window number of an accessibility window (for a picture of that window: screencapture -l)
private func windowNumber(pid: pid_t, frame: CGRect?) -> Int? {
    guard let f = frame, let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
        guard let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
        if abs((b["X"] ?? 0) - f.minX) < 3, abs((b["Y"] ?? 0) - f.minY) < 3, abs((b["Width"] ?? 0) - f.width) < 3, abs((b["Height"] ?? 0) - f.height) < 3 {
            return w[kCGWindowNumber as String] as? Int
        }
    }
    return nil
}

private func readWindow(_ cmd: [String: Any]) {
    let t0 = Date()
    let me = Bundle.main.bundleIdentifier ?? "-"
    let isAide = { (a: NSRunningApplication) in a.bundleIdentifier == me || a.processIdentifier == getpid() }
    var how = "front"
    var app: NSRunningApplication?
    if let p = (cmd["pid"] as? NSNumber)?.int32Value, p > 0 { app = NSRunningApplication(processIdentifier: p); how = "pid" }
    else if let name = cmd["app"] as? String, !name.isEmpty { app = runningApp(name); how = "name" }
    else {
        app = NSWorkspace.shared.frontmostApplication
        // asIfAide: a test of the case where the user is typing in Aide's own box (it is then the front app)
        if app == nil || isAide(app!) || (cmd["asIfAide"] as? Bool) == true { app = topWindowApp(skip: isAide); how = "under-aide" }
    }
    guard let app else { emit(["event": "desktop", "error": "no app", "how": how]); exit(1) }
    var res: [String: Any] = ["event": "desktop", "app": app.localizedName ?? "", "bundle": app.bundleIdentifier ?? "",
                              "pid": Int(app.processIdentifier), "how": how]
    // Chrome is read through Aide's own connection (look.ts): turning on its macOS tree would slow the user's whole browser
    if app.bundleIdentifier == "com.google.Chrome" && (cmd["chrome"] as? Bool) != true {
        res["skipped"] = "chrome"; res["ms"] = Int(Date().timeIntervalSince(t0) * 1000); emit(res); exit(0)
    }
    // a busy app must not hold the key press: each question waits at most this long (default is about 6 s)
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.4)
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(ax, 0.4)
    // Electron apps (Slack, Claude, Obsidian, VS Code) build the tree of their web content only when asked to
    let manual = attr(ax, "AXManualAccessibility") as? Bool
    if manual != true { AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue) }
    if (cmd["enhanced"] as? Bool) == true { res["enhancedSet"] = AXUIElementSetAttributeValue(ax, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue).rawValue }
    if let w = cmd["waitMs"] as? NSNumber { usleep(useconds_t(w.intValue * 1000)) }
    var win: AXUIElement?
    // a window, never the app itself: with the Mac locked Finder answers "focused window" with its own app element, whose
    // tree leads back to itself (2026-12-04: 12k nodes of the same menu bar in 1.5 s)
    let isWindow = { (w: AnyObject?) -> Bool in isAXElement(w) && (attr(w as! AXUIElement, kAXRoleAttribute) as? String) != (kAXApplicationRole as String) }
    if let want = cmd["title"] as? String, !want.isEmpty { // a window by its title (tests, or a role naming the window)
        for w in (attr(ax, kAXWindowsAttribute) as? [AnyObject] ?? []) where isWindow(w) {
            if ((attr(w as! AXUIElement, kAXTitleAttribute) as? String) ?? "").contains(want) { win = (w as! AXUIElement); break }
        }
    }
    for k in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] where win == nil {
        let w = attr(ax, k); if isWindow(w) { win = (w as! AXUIElement); break }
    }
    if win == nil, let ws = attr(ax, kAXWindowsAttribute) as? [AnyObject], let w = ws.first(where: { isWindow($0) }) { win = (w as! AXUIElement) }
    guard let win else {
        res["text"] = ""; res["why"] = "No window"; res["ms"] = Int(Date().timeIntervalSince(t0) * 1000); emit(res); exit(0)
    }
    let wf = frame(win)
    res["window"] = (attr(win, kAXTitleAttribute) as? String) ?? ""
    if let wf { res["frame"] = [Int(wf.minX), Int(wf.minY), Int(wf.width), Int(wf.height)] }
    if let n = windowNumber(pid: app.processIdentifier, frame: wf) {
        res["windowId"] = n
        let on = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).contains { ($0[kCGWindowNumber as String] as? Int) == n }
        res["onScreen"] = on // false: on another desktop (Space) or hidden, so the person does not see it now
    }
    // the screens in the same coordinates as the tree (top-left of the main screen)
    let primaryH = NSScreen.screens.first?.frame.height ?? 0
    let screens = NSScreen.screens.reduce(CGRect.null) { $0.union(CGRect(x: $1.frame.minX, y: primaryH - $1.frame.maxY, width: $1.frame.width, height: $1.frame.height)) }
    let visibleOnly = (cmd["scope"] as? String) != "all"
    let clip = (wf ?? screens).intersection(screens)
    let maxChars = (cmd["max"] as? NSNumber)?.intValue ?? 40000
    let budget = ((cmd["budgetMs"] as? NSNumber)?.doubleValue ?? 1500) / 1000
    var r = WindowReader(maxNodes: 30000, budget: budget, visibleOnly: visibleOnly, maxChars: maxChars)
    r.debug = (cmd["debug"] as? Bool) == true
    r.walk(win, clip: clip, box: 0)
    if r.debug { res["roles"] = r.roles }
    // the web content of an Electron app that was just asked for its tree comes a moment later: read once more
    // (its getter keeps saying "off" after it is on: wait only while no web content is there at all, up to about 1.2 s;
    // the whole read stays within the walk's budget plus that wait, so a slow app never holds the key press longer)
    var tries = 0
    while manual == false && r.webAreas == 0 && tries < 3 && Date().timeIntervalSince(t0) < budget + 1.2 {
        usleep(400_000); tries += 1
        r = WindowReader(maxNodes: 30000, budget: budget, visibleOnly: visibleOnly, maxChars: maxChars)
        r.walk(win, clip: clip, box: 0)
    }
    if tries > 0 { res["again"] = tries }
    var text = r.lines.enumerated().filter { $0.offset == 0 || $0.element != r.lines[$0.offset - 1] }.map { $0.element }.joined(separator: "\n")
    let more = max(0, text.count - maxChars)
    if more > 0 { text = String(text.prefix(maxChars)) }
    res["text"] = text; res["more"] = more; res["nodes"] = r.nodes; res["truncated"] = r.truncated
    res["web"] = r.urls.first ?? ""; res["manual"] = manual.map { $0 ? "on" : "off" } ?? "none"
    res["ms"] = Int(Date().timeIntervalSince(t0) * 1000)
    emit(res)
    exit(0)
}
