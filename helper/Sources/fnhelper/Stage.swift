// 무대 화면: 상자를 띄울 화면. 사용자가 다른 화면(대본, 메모)을 보고 있어도 상자는 무대에 뜬다.
//   VS_SCREEN = external(기본: 맥북이 아닌 첫 화면, 없으면 마우스 화면) | cursor(마우스가 있는 화면) | 화면 이름 일부(예: dell)
// Aide(coworker)가 config/settings.json의 screen 값을 --env로 넘겨준다. src/stage.ts의 pickScreen과 같은 규칙.
import AppKit

func stageScreen() -> NSScreen? {
    let want = (ProcessInfo.processInfo.environment["VS_SCREEN"] ?? "external").lowercased()
    let screens = NSScreen.screens
    let mouse = NSEvent.mouseLocation
    let underMouse = screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
    switch want {
    case "cursor":
        return underMouse
    case "external":
        return screens.first { !$0.localizedName.lowercased().contains("built-in") } ?? underMouse
    default:
        return screens.first { $0.localizedName.lowercased().contains(want) } ?? underMouse
    }
}
