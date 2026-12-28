// Stage screen: the screen to show the box on. Even if the user is looking at another screen (script, notes), the box appears on the stage.
//   VS_SCREEN = external (default: the first screen that is not the MacBook, or the mouse screen if none) | cursor (the screen with the mouse) | part of a screen name (e.g. dell)
// Aide (coworker) passes the screen value from config/settings.json through --env. Same rule as pickScreen in src/stage.ts.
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
