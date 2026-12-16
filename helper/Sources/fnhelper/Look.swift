// 에이드와 역할의 생김새 (2026-12-06 사용자 확정: command-center/docs/aide-look-proposal.md 3차 · 6차).
// - 에이드: 흑백 수묵 원 (2026-12-07 사용자가 고름, command-center/docs/aide-look/enso-ink-bw.html 맨 위 '고른 조합').
//   쉼 = 1번 '스며드는 고리': 거친 먹 고리 안의 흰 긁힘이 아주 느리게(55초에 한 바퀴) 자리를 옮기고, 고리의 흐린 그림자가
//        7초마다 종이에 먹이 스미듯 바깥으로 번지다 사라진다. 돌지 않는다.
//   대답 = (12-07 세 번째, 사용자가 command-center/docs/aide-look/17-enso-swell.html의 3번 '깊은 일렁임'을 고름)
//          고리가 0.35초에 은빛으로 물러나고, 먹이 얇은 꼬리에서 굵은 머리 쪽으로 가는 붓선으로 1.9초에 차오르며
//          2.6초에 걸쳐 넓은 붓길로 열린다. 고리가 열린 뒤 안쪽 먹이 차오르고 흰 가운데가 동공처럼 좁아진다(0.42배).
//          말하는 동안 시계 방향으로 14초에 한 바퀴 돌고, 깔짝이는 웅웅 대신 가로 · 세로 · 기울기가 느리게 엇갈려 일렁인다.
//   듣기 = 고리가 숨 쉬듯 + 목소리만큼 굵어짐, 번짐이 빨라진다 · 생각/일 = 번짐이 빨라진다.
//   노란 햇빛은 뺐다: 검은 커서와 한 세트인 흑백.
// - 역할(서브 에이전트): 갓 쓴 혼불 (14-gat-spin.html, gat6.js). 미리 구운 그림(helper/assets/gat, bake-gat.mjs)을 넘기기만 한다.
//   쉼 = 멈춘 한 장 · 생각(일하는 중) = 한 바퀴 9초 · 대답 = 한 바퀴 12초. 혼 색이 역할마다 다르다.
import AppKit
import SwiftUI

// MARK: - 수묵 원

enum Enso {
    enum Kind: Int { case ring = 0, fill = 1, scratch = 2, scratchMask = 3, fillScratch = 4, fillScratchMask = 5, pupilMask = 6 }
    /// 동공(고리 안 흰 가운데)의 반지름: 시안 TEX(440)의 0.25. 말할 때 이 비율로 줄어든다 (시안 PUPIL_ON).
    static let pupilOn: CGFloat = 0.42
    /// 동공 가림판은 원보다 이만큼 크다: 0.42 × (1 - 0.12) 배로 줄어도 안쪽 먹을 다 덮게
    static let pupilBoard: CGFloat = 2.4
    private static var cache: [Int: CGImage] = [:]
    static var paintMs: [String: Double] = [:] // 성능 확인용: 그림 한 장 그리는 데 든 시간

    /// px × px 화소의 그림 한 장 (크기마다 한 번만 그린다). 시안 페이지의 ringTex / discTex / scratchTex를 그대로 옮겼다.
    static func image(_ kind: Kind, pt: CGFloat, white: Bool = false) -> CGImage? {
        let px = Int((pt * 2).rounded())
        let key = (px * 8 + kind.rawValue) * 2 + (white ? 1 : 0)
        if let c = cache[key] { return c }
        let t0 = CFAbsoluteTimeGetCurrent()
        var img: CGImage?
        if white { img = image(kind, pt: pt).flatMap(whiten) }
        else if kind == .scratchMask { img = image(.scratch, pt: pt).flatMap { maskOf($0, px: px) } }
        else if kind == .fillScratchMask { img = image(.fillScratch, pt: pt).flatMap { maskOf($0, px: px) } }
        else if kind == .pupilMask { img = pupil(px: px) }
        else { img = paint(kind, px: px) }
        paintMs["\(kind)\(white ? "-white" : "")-\(px)"] = (CFAbsoluteTimeGetCurrent() - t0) * 1000
        cache[key] = img
        return img
    }

    /// 같은 모양의 흰색 (접힌 작은 원)
    private static func whiten(_ g: CGImage) -> CGImage? {
        guard let c = CGContext(data: nil, width: g.width, height: g.height, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let r = CGRect(x: 0, y: 0, width: g.width, height: g.height)
        c.draw(g, in: r); c.setBlendMode(.sourceIn); c.setFillColor(red: 1, green: 1, blue: 1, alpha: 1); c.fill(r)
        return c.makeImage()
    }

    /// 고리를 가리는 판: 1.5배 크기의 불투명 판에서 가운데 긁힘만 뚫는다 (돌려도 모서리가 비지 않게 크게)
    private static func maskOf(_ scr: CGImage, px: Int) -> CGImage? {
        let M = Int(Double(px) * 1.5)
        guard let c = CGContext(data: nil, width: M, height: M, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.setFillColor(red: 0, green: 0, blue: 0, alpha: 1); c.fill(CGRect(x: 0, y: 0, width: M, height: M))
        c.setBlendMode(.destinationOut)
        let o = Double(M - px) / 2
        c.draw(scr, in: CGRect(x: o, y: o, width: Double(px), height: Double(px)))
        return c.makeImage()
    }

    /// 동공 가림판: 원보다 pupilBoard배 큰 불투명 판의 가운데에 가장자리가 번진 울퉁불퉁한 구멍 (시안 pupilTex).
    /// 이 판을 줄이면 구멍이 작아져서 흰 가운데가 동공처럼 좁아진다.
    private static func pupil(px: Int) -> CGImage? {
        let M = Int(Double(px) * Double(pupilBoard))
        guard let c = CGContext(data: nil, width: M, height: M, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.setFillColor(red: 0, green: 0, blue: 0, alpha: 1); c.fill(CGRect(x: 0, y: 0, width: M, height: M))
        let TEX = 440.0, k = Double(px) / TEX, o = Double(M - px) / 2
        c.translateBy(x: o, y: o)
        c.setBlendMode(.destinationOut)
        c.setFillColor(red: 0, green: 0, blue: 0, alpha: 0.4)
        for i in 0..<8 { blob(c, k: k, cx: TEX / 2, cy: TEX / 2, r: TEX * 0.25 * (1.08 - 0.03 * Double(i)), seed: 17, amp: 0.14) }
        return c.makeImage()
    }

    // 시안과 같은 난수 (mulberry32)
    struct Rng {
        var a: UInt32
        init(_ seed: Int) { a = UInt32(truncatingIfNeeded: seed) }
        mutating func next() -> Double {
            a = a &+ 0x6D2B79F5
            var t = (a ^ (a >> 15)) &* (1 | a)
            t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
            return Double(t ^ (t >> 14)) / 4294967296
        }
    }
    // 부드러운 1차원 잡음 (값 64개를 이어 붙임)
    struct Noise {
        var v: [Double]
        init(_ seed: Int) { var r = Rng(seed); v = (0..<64).map { _ in r.next() } }
        func at(_ x0: Double) -> Double {
            let n = 64.0, x = (x0.truncatingRemainder(dividingBy: n) + n).truncatingRemainder(dividingBy: n)
            let i = Int(floor(x)), f = x - floor(x), s = f * f * (3 - 2 * f)
            return v[i % 64] * (1 - s) + v[(i + 1) % 64] * s
        }
    }

    /// 한 획의 붓털들: 털마다 먹이 다르고, 먹이 모자라면 끊겨서 흰 긁힘(비백)이 남는다. 크기는 TEX(440) 기준 비율로 받는다.
    private static func bristleArc(_ c: CGContext, k: Double, cx: Double, cy: Double, R: Double, W: Double, a0: Double, sweep: Double,
                                   n: Int = 46, seed: Int = 1, dry: Double = 0.55, white: Bool = false, alpha: Double = 1,
                                   rough: Double = 1, wob: Double = 0.05, steps: Int) {
        var r = Rng(seed)
        let hand = Noise(seed * 977), hand2 = Noise(seed * 331)
        let col: CGFloat = white ? 1 : 0
        for i in 0..<n {
            let off = Double(i) / Double(n - 1) - 0.5, edge = abs(off) * 2
            let nz = Noise(seed * 131 + i * 7), nz2 = Noise(seed * 17 + i * 3), fine = Noise(seed * 59 + i * 11)
            let k0 = 1.2 - 0.4 * edge + 0.35 * (r.next() - 0.5)
            let d = dry * (0.5 + 1.1 * edge * edge + 0.6 * r.next())
            let lw = W / Double(n) * (1.4 + 2.2 * r.next())
            let ph = r.next() * 50, fq = 5 + 7 * r.next()
            let start = edge > 0.6 ? 0.08 * r.next() : 0
            let stop = 1 - (edge > 0.75 ? 0.3 * r.next() : 0)
            var prev: CGPoint?
            var j = Int(floor(start * Double(steps)))
            while Double(j) <= Double(steps) * stop {
                let u = Double(j) / Double(steps), a = a0 - sweep * u
                let w = W * (0.8 + 0.3 * sin(min(1, u * 4) * .pi / 2)) * (1 - 0.45 * u * u) * (0.65 + 0.7 * hand2.at(u * 2.5 + Double(seed)))
                let rr = R * (1 + wob * (hand.at(u * 2.2 + Double(seed)) - 0.5)) + off * w + (nz2.at(u * 7 + ph) - 0.5) * W * 0.1 * rough
                let p = CGPoint(x: (cx + cos(a) * rr) * k, y: (cy + sin(a) * rr) * k)
                let ink = k0 - d * u * 1.3 + (nz.at(u * fq * rough + ph) - 0.5) * 1.5 * rough + (fine.at(u * 60 + ph) - 0.5) * 0.35
                if let q = prev, ink > 0.28 {
                    c.setStrokeColor(red: col, green: col, blue: col, alpha: min(1, 0.45 + ink * 0.7) * alpha)
                    c.setLineWidth(lw * k * (0.5 + 0.5 * min(1, ink)))
                    c.move(to: q); c.addLine(to: p); c.strokePath()
                }
                prev = p
                j += 1
            }
        }
    }

    private static func blob(_ c: CGContext, k: Double, cx: Double, cy: Double, r: Double, seed: Int, amp: Double) {
        var g = Rng(seed); let p = [g.next() * .pi * 2, g.next() * .pi * 2, g.next() * .pi * 2]
        let path = CGMutablePath()
        for i in 0...120 {
            let a = Double(i) / 120 * .pi * 2
            let m = 1 + amp * (sin(a * 3 + p[0]) * 0.5 + sin(a * 7 + p[1]) * 0.3 + sin(a * 17 + p[2]) * 0.2)
            let pt = CGPoint(x: (cx + cos(a) * r * m) * k, y: (cy + sin(a) * r * m) * k)
            if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
        }
        path.closeSubpath(); c.addPath(path); c.fillPath()
    }

    private static func paint(_ kind: Kind, px: Int) -> CGImage? {
        guard let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.translateBy(x: 0, y: CGFloat(px)); c.scaleBy(x: 1, y: -1) // 캔버스와 같은 방향 (y가 아래로)
        c.setLineCap(.round)
        let TEX = 440.0, C = TEX / 2, k = Double(px) / TEX, TAU = Double.pi * 2
        // 붓털 한 가닥을 몇 토막으로 그을지: 작은 원은 덜 (보이는 차이 없이 빨리)
        let steps = max(90, min(300, Int(Double(px) * 1.4)))
        switch kind {
        case .ring:
            bristleArc(c, k: k, cx: C, cy: C, R: TEX * 0.32, W: TEX * 0.17, a0: -1.9, sweep: TAU * 0.9, n: px < 100 ? 30 : 48, seed: 3, dry: 0.85, wob: 0.1, steps: steps)
        case .fill:
            // 고리 안에 차오르는 먹 (시안 fillTex(61)). 2026-12-07 사용자 검은색을 줄이고 흰색을 늘린다:
            // 옅은 바탕 + 마른 붓 세 획 + 흰 긁힘 스물여섯. 가운데 흰 동공은 pupilMask가 뚫는다.
            let seed = 61
            var r = Rng(seed); let R = TEX * 0.27
            c.setFillColor(red: 0, green: 0, blue: 0, alpha: 0.5)
            blob(c, k: k, cx: C, cy: C, r: R * 0.82, seed: seed, amp: 0.15)
            let strokes: [(Double, Double, Double)] = [(0.45, 0.9, 1.1), (0.78, 0.48, 1), (0.3, 0.55, 0.8)]
            for (i, s) in strokes.enumerated() {
                let dx = (r.next() - 0.5) * R * 0.1, dy = (r.next() - 0.5) * R * 0.1, a0 = r.next() * TAU
                bristleArc(c, k: k, cx: C + dx, cy: C + dy, R: R * s.0, W: R * s.1, a0: a0, sweep: TAU * s.2, n: px < 100 ? 24 : 34,
                           seed: seed + i * 13, dry: 0.55 + 0.12 * Double(i), wob: 0.08, steps: steps)
            }
            c.setBlendMode(.destinationOut)
            for i in 0..<26 {
                let rr = R * (0.15 + 0.85 * r.next()), w = R * (0.03 + 0.07 * r.next()), a0 = r.next() * TAU, sw = TAU * (0.15 + 0.35 * r.next())
                bristleArc(c, k: k, cx: C, cy: C, R: rr, W: w, a0: a0, sweep: sw, n: 6, seed: seed + 300 + i, dry: 1.4, alpha: 0.9, rough: 1.8, steps: steps)
            }
            c.setBlendMode(.normal)
        case .scratch, .scratchMask, .fillScratch, .fillScratchMask, .pupilMask:
            // 고리의 긁힘은 씨앗 5, 안쪽 먹 위를 도는 긁힘은 씨앗 9 (시안 scratchTex)
            let seed = (kind == .scratch || kind == .scratchMask) ? 5 : 9
            var r = Rng(seed)
            for i in 0..<7 {
                let R = TEX * (0.1 + 0.26 * r.next()), w = TEX * (0.015 + 0.03 * r.next()), a0 = r.next() * TAU, sw = TAU * (0.12 + 0.3 * r.next())
                bristleArc(c, k: k, cx: C, cy: C, R: R, W: w, a0: a0, sweep: sw, n: 9, seed: seed + i * 5, dry: 1.4, alpha: 0.95, rough: 1.6, steps: steps)
            }
        }
        return c.makeImage()
    }

    /// 느린 일렁임 (시안 17의 sw): 말소리의 큰 흐름만 남긴 물결, 0~1. 2026-12-07 사용자 일렁이는 모양으로. 두 주파수가 1/30의 배수(10/30, 17/30)라 30초마다 정확히 이어져, 30초치를 미리 뽑아 되풀이한다.
    static let swellPeriod = 30.0
    static func swell(_ t: Double, _ ph: Double = 0) -> Double {
        let tau = Double.pi * 2
        return 0.5 + 0.5 * (0.6 * sin(tau * 10 / 30 * t + ph) + 0.4 * sin(tau * 17 / 30 * t + 1.7 + ph * 1.3))
    }
    /// 고리의 붓길 (ring을 그린 bristleArc와 같은 값): 머리 각 -1.9에서 캔버스 각이 줄어드는 쪽으로 0.9바퀴, 반지름 0.32
    static let headAngle = -1.9, sweepTurns = 0.9, ringRadius: CGFloat = 0.32
}

/// 에이드의 수묵 원. mode: idle · listening · thinking · working · tool · speaking.
/// 2026-12-06, 이유: 내가 말하거나 타이핑할 때 가만히 있으면 안 듣는 것 같다 → 듣기 · 입력 중에는 숨 쉬듯 커졌다 줄어들며
/// (목소리가 크면 더 크게) 획이 굵어진다. 2026-12-07: 흑백, 쉼 = 스며드는 고리, 대답 = 꼬리부터 붓길이 열리며 돌고 일렁인다(17번 시안 3번).
/// 2026-12-07 사용자 CPU를 낭비하지 않는다: 붓자국은 미리 한 번 그린 고정 그림이고, 움직임(그림자 번짐, 긁힘 회전,
/// 일렁임, 숨)은 Core Animation이 창 서버에서 돌린다. 앱은 모드가 바뀔 때만 일한다. 창이 안 보이면 애니메이션을 뗀다.
struct EnsoView: NSViewRepresentable {
    var mode: String
    var level: Double = 0
    var size: CGFloat = 72
    var typing = false // 쓰기 상자에 글을 쓰는 중: 듣기와 같게 살아 있다
    var white = false // 접힌 작은 원: 먹 대신 흰색 (2026-12-06, 사용자)
    var idleTurn: Double? = nil // (예전 회전용, 이제 쓰지 않는다: 원은 돌지 않고 번진다)

    private var hearing: Bool { mode == "listening" || (typing && (mode == "idle" || mode == "listening")) }

    func makeNSView(context: Context) -> EnsoLayerView { EnsoLayerView(size: size, white: white) }
    func updateNSView(_ v: EnsoLayerView, context: Context) {
        let state: EnsoLayerView.State = mode == "speaking" ? .speaking : hearing ? .hearing
            : (mode == "thinking" || mode == "working" || mode == "tool") ? .busy : .idle
        v.set(state: state, level: hearing ? min(1, level * 1.6) : 0)
    }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: EnsoLayerView, context: Context) -> CGSize? { CGSize(width: size, height: size) }
}

final class EnsoLayerView: NSView {
    enum State { case idle, busy, hearing, speaking }
    private let size: CGFloat
    private var state: State = .idle
    private var level: Double = 0
    private var running = false
    // root > voiceGroup(목소리 크기) > swayGroup(일렁임) > spin(말할 때 시계 방향 회전) > inkGroup · ringGroup
    private let ringGroup = CALayer(), voiceGroup = CALayer(), swayGroup = CALayer(), spin = CALayer()
    private let shadows = [CALayer(), CALayer()], thick = [CALayer(), CALayer()]
    private let main = CALayer(), mask = CALayer()
    // 말할 때 꼬리부터 열리는 고리: openBox(붓길 따라 그어지는 선 가림판 openPath) > openRing(같은 고리 + 같은 긁힘 가림판)
    private let openBox = CALayer(), openRing = CALayer(), openMask = CALayer(), openPath = CAShapeLayer()
    // 말할 때 고리 안에 차오르는 먹: inkGroup(동공 가림판으로 가운데를 비움) > ink(도는 긁힘 가림판)
    private let inkGroup = CALayer(), ink = CALayer(), inkScratch = CALayer(), pupilBox = CALayer(), pupil = CALayer()
    private var spinAngle: Double = 0 // 멈춘 자리 (다음에 말할 때 여기서 이어 돈다)
    static let inkTone: Float = 0.85 // 차오른 먹의 짙기 (시안 FILL)
    // 시안 17의 시간 (초)
    static let fade = 0.35, open = 1.9, widenAt = 0.2, widen = 2.6, inkAt = 1.2, inkIn = 1.4, out = 1.0, turn = 14.0
    static let paleTone: Float = 0.2 // 말 시작에 물러난 고리의 짙기
    static let bandMin: CGFloat = 0.024, bandMax: CGFloat = 0.68 // 열리는 붓길의 굵기 (원 지름에 대한 비: 시안 HMIN·HMAX의 두 배)

    init(size: CGFloat, white: Bool) {
        self.size = size
        super.init(frame: NSRect(x: 0, y: 0, width: size, height: size))
        wantsLayer = true
        let root = layer!
        let b = CGRect(x: 0, y: 0, width: size, height: size)
        let ring = Enso.image(.ring, pt: size, white: white)
        func fill(_ l: CALayer, _ img: CGImage?) { l.frame = b; l.contents = img; l.contentsGravity = .resize; l.contentsScale = 2 }
        for l in [voiceGroup, swayGroup, spin, inkGroup, ringGroup, pupilBox, openBox] { l.frame = b }
        root.addSublayer(voiceGroup)
        voiceGroup.addSublayer(swayGroup)
        swayGroup.addSublayer(spin)
        spin.addSublayer(inkGroup) // 먹은 고리 밑에
        spin.addSublayer(ringGroup)
        for l in shadows + thick { fill(l, ring); l.opacity = 0; ringGroup.addSublayer(l) }
        fill(main, ring)
        let scratchMask = Enso.image(.scratchMask, pt: size)
        mask.frame = b.insetBy(dx: -size * 0.25, dy: -size * 0.25)
        mask.contents = scratchMask; mask.contentsGravity = .resize
        main.mask = mask
        ringGroup.addSublayer(main)
        // 열리는 고리: 고리와 같은 그림, 같은 긁힘. 가림판은 꼬리에서 머리로 그어지는 선 (시계 방향, 화면 y가 위라 각이 줄어드는 쪽)
        fill(openRing, ring)
        openMask.frame = mask.frame; openMask.contents = scratchMask; openMask.contentsGravity = .resize
        openRing.mask = openMask
        openBox.addSublayer(openRing)
        let c = CGPoint(x: size / 2, y: size / 2), r = Enso.ringRadius * size
        let head = -Enso.headAngle, tail = head + 2 * Double.pi * Enso.sweepTurns // 캔버스 각(y 아래) → 화면 각(y 위)
        let p = CGMutablePath()
        p.addArc(center: c, radius: r, startAngle: CGFloat(tail + 0.12), endAngle: CGFloat(head - 0.12), clockwise: true)
        openPath.frame = b; openPath.path = p
        openPath.fillColor = nil; openPath.strokeColor = NSColor.black.cgColor; openPath.lineCap = .round
        openPath.lineWidth = Self.bandMax * size; openPath.strokeEnd = 1
        openBox.mask = openPath
        openBox.opacity = 0
        ringGroup.addSublayer(openBox)
        fill(ink, Enso.image(.fill, pt: size, white: white))
        inkScratch.frame = mask.frame
        inkScratch.contents = Enso.image(.fillScratchMask, pt: size); inkScratch.contentsGravity = .resize
        ink.mask = inkScratch
        inkGroup.addSublayer(ink)
        let pb = (Enso.pupilBoard - 1) / 2 * size
        pupil.frame = b.insetBy(dx: -pb, dy: -pb)
        pupil.contents = Enso.image(.pupilMask, pt: size); pupil.contentsGravity = .resize
        pupilBox.addSublayer(pupil)
        inkGroup.mask = pupilBox
        inkGroup.opacity = 0
        if white { root.shadowColor = NSColor.black.cgColor; root.shadowOpacity = 0.35; root.shadowRadius = 1.2; root.shadowOffset = .zero }
    }
    required init?(coder: NSCoder) { fatalError() }

    override var intrinsicContentSize: NSSize { NSSize(width: size, height: size) }

    func set(state s: State, level l: Double) {
        let changed = s != state
        let wasSpeaking = state == .speaking
        state = s
        if abs(l - level) > 0.02 || changed { // 목소리 크기: 바뀔 때만 (마이크 크기는 원래 SwiftUI가 보내는 값)
            level = l
            CATransaction.begin(); CATransaction.setAnimationDuration(0.12)
            let k = 1 + 0.05 * l
            voiceGroup.transform = CATransform3DMakeScale(k, k, 1)
            CATransaction.commit()
        }
        if changed {
            if s == .speaking { speakIn() } else if wasSpeaking { speakOut() }
            CATransaction.begin(); CATransaction.setAnimationDuration(0.35)
            for t in thick { t.opacity = s == .hearing ? 0.7 : 0 }
            CATransaction.commit()
            if running { start() }
        }
    }

    // 말 시작 (시안 17 3번): 한 번만 도는 애니메이션들. 모델 값은 끝 값으로 두고, 처음 값에서 시작하게 한다 (fillMode backwards).
    private func speakIn() {
        let now = CACurrentMediaTime()
        func once(_ l: CALayer, _ key: String, from: Any, to: Any, at: Double, dur: Double, ease: CAMediaTimingFunctionName = .easeInEaseOut) {
            let a = CABasicAnimation(keyPath: key)
            a.fromValue = from; a.toValue = to; a.beginTime = now + at; a.duration = dur
            a.fillMode = .backwards; a.timingFunction = CAMediaTimingFunction(name: ease)
            l.add(a, forKey: "in-" + key)
        }
        let mo = main.presentation()?.opacity ?? 1, oo = openBox.presentation()?.opacity ?? 0
        CATransaction.begin(); CATransaction.setDisableActions(true)
        main.opacity = Self.paleTone; openBox.opacity = 1
        openPath.strokeEnd = 1; openPath.lineWidth = Self.bandMax * size
        inkGroup.opacity = Self.inkTone
        pupilBox.transform = CATransform3DMakeScale(Enso.pupilOn, Enso.pupilOn, 1)
        CATransaction.commit()
        once(main, "opacity", from: mo, to: Self.paleTone, at: 0, dur: Self.fade)
        once(openBox, "opacity", from: oo, to: 1, at: 0, dur: Self.fade)
        once(openPath, "strokeEnd", from: 0, to: 1, at: 0, dur: Self.open)
        once(openPath, "lineWidth", from: Self.bandMin * size, to: Self.bandMax * size, at: Self.widenAt, dur: Self.widen)
        once(inkGroup, "opacity", from: 0, to: Self.inkTone, at: Self.inkAt, dur: Self.inkIn)
        once(pupilBox, "transform.scale", from: 1, to: Enso.pupilOn, at: Self.inkAt, dur: Self.inkIn)
    }

    // 말 끝: 온 고리로 돌아오고 안쪽 먹이 빠진다. 회전은 멈춘 자리에서 천천히 선다.
    private func speakOut() {
        for l in [main, openBox, openPath, inkGroup, pupilBox] as [CALayer] { l.removeAnimation(forKey: "in-opacity") }
        openPath.removeAllAnimations(); pupilBox.removeAllAnimations()
        CATransaction.begin(); CATransaction.setAnimationDuration(Self.out)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
        main.opacity = 1; openBox.opacity = 0; inkGroup.opacity = 0
        pupilBox.transform = CATransform3DIdentity
        CATransaction.commit()
        let cur = holdSpin()
        let stopAt = cur - 2 * Double.pi / Self.turn * Self.out / 2 // 같은 빠르기에서 고르게 느려지며 멈춘다
        let a = CABasicAnimation(keyPath: "transform.rotation.z")
        a.fromValue = cur; a.toValue = stopAt; a.duration = Self.out; a.timingFunction = CAMediaTimingFunction(name: .easeOut)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        spin.transform = CATransform3DMakeRotation(CGFloat(stopAt), 0, 0, 1); spinAngle = stopAt
        CATransaction.commit()
        spin.add(a, forKey: "settle")
    }

    /// 도는 중이면 지금 보이는 각을 모델 값으로 붙잡고 회전을 뗀다 (떼어도 제자리에서 튀지 않게)
    @discardableResult private func holdSpin() -> Double {
        if spin.animation(forKey: "turn") != nil, let v = spin.presentation()?.value(forKeyPath: "transform.rotation.z") as? Double {
            spinAngle = v
            CATransaction.begin(); CATransaction.setDisableActions(true)
            spin.transform = CATransform3DMakeRotation(CGFloat(v), 0, 0, 1)
            CATransaction.commit()
        }
        spin.removeAnimation(forKey: "turn")
        return spinAngle
    }

    // 창이 보일 때만 돈다 (접혀 숨었거나 가려졌으면 애니메이션을 떼어 창 서버도 쉰다)
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        if let w = window { NotificationCenter.default.addObserver(self, selector: #selector(seen), name: NSWindow.didChangeOcclusionStateNotification, object: w) }
        seen()
    }
    override func viewDidHide() { super.viewDidHide(); seen() }
    override func viewDidUnhide() { super.viewDidUnhide(); seen() }
    @objc private func seen() {
        let on = window.map { $0.occlusionState.contains(.visible) } == true && !isHiddenOrHasHiddenAncestor
        if on { start() } else { stop() }
    }

    private func stop() {
        running = false
        // 한 번만 도는 말 시작 · 끝(먹 차오름, 동공, 붓길 열림, 회전 멈춤)은 건드리지 않는다
        holdSpin()
        for l in shadows + thick + [main, mask, openMask, ringGroup, swayGroup, inkScratch, pupil] {
            for k in l.animationKeys() ?? [] where !k.hasPrefix("in-") { l.removeAnimation(forKey: k) }
        }
    }

    private func start() {
        stop(); running = true
        let now = CACurrentMediaTime()
        func anim(_ key: String, _ values: [Double], _ dur: Double, offset: Double = 0) -> CAKeyframeAnimation {
            let a = CAKeyframeAnimation(keyPath: key)
            a.values = values; a.duration = dur; a.repeatCount = .infinity; a.timeOffset = offset
            a.beginTime = now; a.isRemovedOnCompletion = false; a.calculationMode = .linear
            return a
        }
        if state == .speaking {
            // 시계 방향으로 14초에 한 바퀴, 멈췄던 자리에서 이어서 (화면 y가 위라 −가 시계 방향)
            spin.removeAnimation(forKey: "settle")
            let t = CABasicAnimation(keyPath: "transform.rotation.z")
            t.fromValue = spinAngle; t.toValue = spinAngle - 2 * Double.pi; t.duration = Self.turn
            t.repeatCount = .infinity; t.beginTime = now; t.isRemovedOnCompletion = false
            spin.add(t, forKey: "turn")
            // 깊은 일렁임: 가로 · 세로 크기가 엇갈려 5% 안에서, 기울기가 ±0.025 라디안으로. 30초치를 1/10초마다 미리 뽑아 되풀이.
            // 처음 값을 빼서 시작이 정확히 1(제자리)이라 튀지 않는다. 안쪽 동공도 같은 물결로 숨 쉰다.
            let P = Enso.swellPeriod
            let ts = Array(stride(from: 0.0, through: P, by: 0.1))
            func wave(_ ph: Double) -> [Double] { let z = Enso.swell(0, ph); return ts.map { Enso.swell($0, ph) - z } }
            let g = CAAnimationGroup()
            g.animations = [anim("transform.scale.x", wave(0).map { 1 + 0.05 * $0 }, P),
                            anim("transform.scale.y", wave(2.1).map { 1 + 0.05 * $0 }, P),
                            anim("transform.rotation.z", wave(4).map { 0.05 * $0 }, P)]
            g.duration = P; g.repeatCount = .infinity; g.beginTime = now
            swayGroup.add(g, forKey: "sway")
            pupil.add(anim("transform.scale", wave(1).map { 1 - 0.12 * $0 }, P), forKey: "sway")
            inkScratch.add(anim("transform.rotation.z", [0, -2 * Double.pi], 40), forKey: "turn")
        }
        // 고리의 흐린 그림자: 바깥으로 번지다 사라진다 (두 겹이 엇갈려 늘 하나는 번지는 중).
        let period = state == .hearing ? 3.5 : state == .busy ? 4.5 : 7
        let ps: [Double] = Array(stride(from: 0.0, through: 1.0, by: 1.0 / 24))
        for (i, l) in shadows.enumerated() {
            let g = CAAnimationGroup()
            let sc: [Double] = ps.map { (p: Double) -> Double in 1 + 0.1 * p }
            let op: [Double] = ps.map { (p: Double) -> Double in 0.38 * pow(sin(Double.pi * p), 1.6) }
            let ro: [Double] = ps.map { (p: Double) -> Double in 0.04 * p }
            g.animations = [anim("transform.scale", sc, period), anim("opacity", op, period), anim("transform.rotation.z", ro, period)]
            g.duration = period; g.repeatCount = .infinity; g.timeOffset = period * 0.5 * Double(i); g.beginTime = now
            l.add(g, forKey: "seep")
        }
        // 고리 속 흰 긁힘이 아주 느리게 자리를 옮긴다 (반시계, 55초에 한 바퀴). 화면 좌표는 y가 위라 +가 반시계.
        // 열리는 고리의 긁힘도 같은 박자로 돌아, 은빛 고리와 먹 고리의 긁힘이 겹친다.
        for m in [mask, openMask] { m.add(anim("transform.rotation.z", [0, 2 * Double.pi], 55), forKey: "turn") }
        if state == .hearing { // 숨: 1.6초에 한 번
            let br: [Double] = ps.map { (u: Double) -> Double in 0.995 + 0.025 * sin(u * 2 * Double.pi) }
            ringGroup.add(anim("transform.scale", br, 1.6), forKey: "breath")
            thick[0].add(anim("transform.scale", [0.987, 0.955, 0.987], 1.6), forKey: "t")
            thick[1].add(anim("transform.scale", [1.013, 1.045, 1.013], 1.6), forKey: "t")
        }
    }
}

/// 역할의 혼 색 (gat.js GAT.SOUL과 같게): 역할 이름 글자와 이어서 하기 버튼의 점.
/// PM은 에이드 자신이라 검정이다 (에이드는 흑백 · 실버, 2026-12-07, 이유: 노랑은 되살리지 않는다).
func soulColor(_ role: String) -> Color {
    switch Gat.key(role) {
    case "pm": return ink
    case "coder": return Color(red: 0.247, green: 0.663, blue: 0.788)
    case "designer": return Color(red: 0.871, green: 0.435, blue: 0.612)
    case "bd": return Color(red: 0.91, green: 0.561, blue: 0.298)
    case "career-coach": return Color(red: 0.435, green: 0.561, blue: 0.878)
    case "applier": return Color(red: 0.231, green: 0.71, blue: 0.549)
    default: return Color(red: 0.561, green: 0.608, blue: 0.702)
    }
}

/// 이름표 한 줄 (2026-12-06 사용자): 색 표식 없이 글자만. 역할 상자는 "Coder at 프로젝트", 에이드 상자는 프로젝트만.
/// 역할 이름은 갓과 같은 색 글자, 프로젝트는 회색. 모델은 상자 오른쪽 위 구석에 따로 둔다.
struct TagStrip: View {
    var pack: String? = nil
    var role: String? = nil
    var body: some View {
        HStack(spacing: 4) {
            if let role, !role.isEmpty {
                Text(roleName(role)).font(.system(size: 11, weight: .bold)).foregroundColor(soulColor(role)).lineLimit(1).fixedSize()
                if let pack, !pack.isEmpty { Text("at").font(.system(size: 10.5, weight: .medium)).foregroundColor(ink.opacity(0.45)) }
            }
            if let pack, !pack.isEmpty {
                Text(pack).font(.system(size: 11, weight: .semibold)).foregroundColor(ink.opacity(role == nil ? 0.85 : 0.6)).lineLimit(1).fixedSize()
            }
        }
        .padding(.horizontal, 9).frame(height: 21)
        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(paper))
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(ink.opacity(0.14), lineWidth: 0.8))
        .shadow(color: ink.opacity(0.1), radius: 3, y: 1)
    }
}

// MARK: - 갓 쓴 혼불

enum Gat {
    struct Meta { var px: Int; var py: Int; var fps: Double; var cols: Int; var box: [Double]; var counts: [String: Int] }
    private static var frames: [String: [CGImage]] = [:]
    static let meta: Meta? = {
        guard let dir, let d = try? Data(contentsOf: dir.appendingPathComponent("meta.json")),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
        var counts: [String: Int] = [:]
        for (k, v) in j { if let n = v as? Int, k.contains("-") { counts[k] = n } }
        return Meta(px: j["px"] as? Int ?? 106, py: j["py"] as? Int ?? 115, fps: j["fps"] as? Double ?? 12, cols: j["cols"] as? Int ?? 12,
                    box: j["box"] as? [Double] ?? [-70, -56, 140, 152], counts: counts)
    }()
    /// 앱 안 Resources/gat (build-app.sh가 넣는다). 앱 밖에서 돌릴 때는 저장소의 helper/assets/gat.
    static let dir: URL? = {
        if let r = Bundle.main.resourceURL?.appendingPathComponent("gat"), FileManager.default.fileExists(atPath: r.path) { return r }
        let dev = URL(fileURLWithPath: projectDir).appendingPathComponent("helper/assets/gat")
        return FileManager.default.fileExists(atPath: dev.path) ? dev : nil
    }()

    /// 역할 이름 → 구운 그림의 이름 (gat.js GAT.key와 같게)
    static func key(_ role: String) -> String {
        switch role.lowercased() {
        case "pm", "planner": return "pm"
        case "coder", "dev": return "coder"
        case "designer": return "designer"
        case "bd", "sales": return "bd"
        case "career coach", "coach": return "career-coach"
        case "applier", "application writer": return "applier"
        default: return "other"
        }
    }

    /// 구운 그림에는 역할 색이 있다. 에이드 자신(PM)만 흑백으로 바꾼다. 불러올 때 한 번만 (투명도는 그대로).
    private static func mono(_ img: CGImage) -> CGImage {
        let w = img.width, h = img.height
        guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return img }
        c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let data = c.data else { return img }
        let p = data.bindMemory(to: UInt8.self, capacity: w * h * 4)
        for i in stride(from: 0, to: w * h * 4, by: 4) {
            let y = UInt8((Int(p[i]) * 299 + Int(p[i + 1]) * 587 + Int(p[i + 2]) * 114) / 1000)
            p[i] = y; p[i + 1] = y; p[i + 2] = y
        }
        return c.makeImage() ?? img
    }

    static func sheet(_ name: String, mono gray: Bool = false) -> [CGImage] {
        let slot = gray ? name + "-mono" : name
        if let f = frames[slot] { return f }
        guard let meta, let dir, let n = meta.counts[name],
              let src = CGImageSourceCreateWithURL(dir.appendingPathComponent(name + ".png") as CFURL, nil),
              let raw = CGImageSourceCreateImageAtIndex(src, 0, nil) else { frames[slot] = []; return [] }
        let all = gray ? mono(raw) : raw
        var out: [CGImage] = []
        for i in 0..<n {
            let r = CGRect(x: (i % meta.cols) * meta.px, y: (i / meta.cols) * meta.py, width: meta.px, height: meta.py)
            if let c = all.cropping(to: r) { out.append(c) }
        }
        frames[slot] = out
        return out
    }
}

/// 역할 하나의 갓 쓴 혼불. state: rest · think · speak. size = 시안의 그림 너비(116 단위)가 차지하는 pt.
/// 꼬리는 아래로 size 밖까지 흘러내린다 (자리는 size × size만 차지한다).
struct GatView: View {
    var role: String
    var state: String = "rest"
    var size: CGFloat = 44
    var mono = false // 에이드 자신의 상자("PM at Aide")

    var body: some View {
        let name = "\(Gat.key(role))-\(state)"
        let fr = Gat.sheet(name, mono: mono || Gat.key(role) == "pm")
        let m = Gat.meta
        let k = size / 116 // 시안의 한 단위 = k pt
        let w = CGFloat(m?.box[2] ?? 140) * k, h = CGFloat(m?.box[3] ?? 152) * k
        // 시안 viewBox(-58 -50 116 110)의 가운데(0, 5)를 자리의 가운데에 둔다
        let dy = (CGFloat((m?.box[1] ?? -56) + (m?.box[3] ?? 152) / 2) - 5) * k
        let fps = m?.fps ?? 12
        // 쉼은 한 장: 시계를 돌리지 않는다 (쉬는 동안 CPU 0)
        TimelineView(.periodic(from: .distantPast, by: fr.count > 1 ? 1 / fps : 3600)) { ctx in
            let i = fr.count > 1 ? Int(ctx.date.timeIntervalSinceReferenceDate * fps) % fr.count : 0
            frame(fr, i, w, h).offset(y: dy).frame(width: size, height: size)
        }
        .id(name)
    }

    @ViewBuilder private func frame(_ fr: [CGImage], _ i: Int, _ w: CGFloat, _ h: CGFloat) -> some View {
        if fr.indices.contains(i) {
            Image(decorative: fr[i], scale: 1).resizable().interpolation(.high).frame(width: w, height: h)
        } else {
            Circle().fill(Color.gray.opacity(0.4)).frame(width: size * 0.4, height: size * 0.4)
        }
    }
}
