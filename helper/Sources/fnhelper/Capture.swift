// 화면 전체 캡처: 맨 앞 앱의 창이 있는 화면(없으면 마우스가 있는 화면)을 PNG로 저장한다.
//   fnhelper --capture /path/out.png [--max 1600]
// 화면 기록 권한은 Fnhelper 앱 기준으로 한 번만 허용하면 된다 (고정 서명이라 다시 빌드해도 유지).
import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers

/// mark: 클릭할 위치(전역 화면 좌표, 위 기준)에 빨간 표시를 그린다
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
            // 마우스가 있는 NSScreen의 displayID와 같은 SCDisplay를 고른다
            // 클릭 표시가 있으면 그 위치가 있는 화면을, 없으면 마우스가 있는 화면을 찍는다
            let primaryTop = NSScreen.screens.first?.frame.height ?? 0
            // 순서: 클릭 표시 위치 → 맨 앞 앱의 창이 있는 화면 → 마우스가 있는 화면
            // (모니터가 두 대면 마우스는 노트북에, 작업 창은 외장 모니터에 있을 수 있다)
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
            // 오른쪽 위 Aide 창은 빼고 찍는다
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
                // 전역 좌표 → 이 스크린샷의 픽셀 (CGContext는 아래 기준이라 y를 뒤집는다)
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
            // 스크린샷 픽셀 → 전역 화면 좌표(위 기준) 변환용: 이 화면의 왼쪽 위 위치와 배율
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
