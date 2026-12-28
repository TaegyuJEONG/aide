// Full-screen capture: saves the screen that has the frontmost app's window (otherwise the screen with the mouse) as a PNG.
//   fnhelper --capture /path/out.png [--max 1600]
// The screen recording permission only needs to be allowed once for the Fnhelper app (it is kept across rebuilds because of the fixed signature).
import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers

/// mark: draws a red mark at the position to be clicked (global screen coordinates, top-based)
func runCapture(out: String, maxWidth: Int, mark: CGPoint? = nil) {
    if !CGPreflightScreenCaptureAccess() {
        // never asks here: only "Show me the switch" asks (Perms.swift)
        emit(["event": "capture", "error": "screen_recording_permission"])
        exit(2)
    }
    Task {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            let mouse = NSEvent.mouseLocation
            // Picks the SCDisplay that matches the displayID of the NSScreen with the mouse
            // If there is a click mark, captures the screen containing that position; otherwise, the screen with the mouse
            let primaryTop = NSScreen.screens.first?.frame.height ?? 0
            // Order: click mark position → screen with the frontmost app's window → screen with the mouse
            // (with two monitors, the mouse may be on the laptop and the working window on the external monitor)
            let frontPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
            let frontWin = content.windows
                .filter { $0.owningApplication?.processID == frontPID && frontPID != ProcessInfo.processInfo.processIdentifier
                    && $0.windowLayer == 0 && $0.isOnScreen && $0.frame.width > 100 && $0.frame.height > 100 }
                .max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
            let winCenter = frontWin.map { CGPoint(x: $0.frame.midX, y: primaryTop - $0.frame.midY) }
            let at = mark.map { CGPoint(x: $0.x, y: primaryTop - $0.y) } ?? winCenter ?? mouse
            let screen = NSScreen.screens.first { NSMouseInRect(at, $0.frame, false) } ?? NSScreen.main
            let wantID = (screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
            guard let display = content.displays.first(where: { $0.displayID == wantID }) ?? content.displays.first else {
                throw NSError(domain: "capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "no display"])
            }
            // Captures without the Aide window at the top right
            let mine = content.windows.filter { $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier }
            let filter = SCContentFilter(display: display, excludingWindows: mine)
            let cfg = SCStreamConfiguration()
            let scale = min(1.0, Double(maxWidth) / Double(display.width))
            cfg.width = Int(Double(display.width) * scale)
            cfg.height = Int(Double(display.height) * scale)
            cfg.showsCursor = true
            var image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
            if let mark, let f = screen?.frame {
                let primaryH = NSScreen.screens.first?.frame.height ?? 0
                let pxPerPt = Double(cfg.width) / f.width
                // Global coordinates → pixels of this screenshot (CGContext is bottom-based, so y is flipped)
                let px = (mark.x - f.minX) * pxPerPt
                let pyTop = (mark.y - (primaryH - f.maxY)) * pxPerPt
                if let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                       space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
                    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
                    let c = CGPoint(x: px, y: Double(image.height) - pyTop)
                    ctx.setStrokeColor(CGColor(red: 1, green: 0.15, blue: 0.15, alpha: 1))
                    ctx.setLineWidth(3)
                    ctx.strokeEllipse(in: CGRect(x: c.x - 16, y: c.y - 16, width: 32, height: 32))
                    ctx.setFillColor(CGColor(red: 1, green: 0.15, blue: 0.15, alpha: 0.9))
                    ctx.fillEllipse(in: CGRect(x: c.x - 4, y: c.y - 4, width: 8, height: 8))
                    if let marked = ctx.makeImage() { image = marked }
                }
            }
            let url = URL(fileURLWithPath: out)
            guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
                throw NSError(domain: "capture", code: 2, userInfo: [NSLocalizedDescriptionKey: "cannot write png"])
            }
            CGImageDestinationAddImage(dest, image, nil)
            CGImageDestinationFinalize(dest)
            // For converting screenshot pixels → global screen coordinates (top-based): this screen's top-left position and scale
            let primaryH = NSScreen.screens.first?.frame.height ?? 0
            let f = screen?.frame ?? .zero
            emit(["event": "capture", "out": out, "width": cfg.width, "height": cfg.height, "display": screen?.localizedName ?? "",
                  "originX": f.minX, "originY": primaryH - f.maxY, "scale": scale * Double(display.width) / f.width])
            exit(0)
        } catch {
            emit(["event": "capture", "error": error.localizedDescription])
            exit(1)
        }
    }
    RunLoop.main.run()
}
