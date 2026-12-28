// The look of Aide and the roles (confirmed by the user on 2026-12-06: command-center/docs/aide-look-proposal.md rounds 3 · 6).
// - Aide: a black-and-white ink wash circle (chosen by the user on 2026-12-07, the 'chosen combination' at the top of command-center/docs/aide-look/enso-ink-bw.html).
//   Rest = no. 1 'soaking ring': the white scratches inside a rough ink ring move very slowly (one turn in 55 seconds), and the ring's faint shadow
//        spreads outward every 7 seconds like ink soaking into paper, then disappears. It does not spin.
//   Answering = (third time on 12-07, the user chose no. 3 'deep ripple' from command-center/docs/aide-look/17-enso-swell.html)
//          the ring recedes into silver in 0.35 seconds, the ink fills in over 1.9 seconds as a brush line going from the thin tail toward the thick head,
//          and it opens into a wide brush stroke over 2.6 seconds. After the ring has opened, the inner ink fills up and the white center narrows like a pupil (to 0.42 times).
//          While speaking it turns clockwise once every 14 seconds, and instead of a jittery buzz, its width · height · tilt ripple slowly out of step with each other.
//   Listening = the ring as if breathing + thickens with the voice, the spreading speeds up · thinking/working = the spreading speeds up.
//   The yellow sunlight was removed: black and white, as a set with the black cursor.
// - Roles (sub-agents): a spirit flame wearing a gat (14-gat-spin.html, gat6.js). It only flips through pre-baked images (helper/assets/gat, bake-gat.mjs).
//   Rest = one still frame · thinking (working) = one turn in 9 seconds · answering = one turn in 12 seconds. The spirit color differs for each role.
import AppKit
import SwiftUI

// MARK: - Ink wash circle

enum Enso {
    enum Kind: Int { case ring = 0, fill = 1, scratch = 2, scratchMask = 3, fillScratch = 4, fillScratchMask = 5, pupilMask = 6 }
    /// Radius of the pupil (the white center inside the ring): 0.25 of the mockup's TEX (440). It shrinks by this ratio when speaking (the mockup's PUPIL_ON).
    static let pupilOn: CGFloat = 0.42
    /// The pupil cover plate is this much larger than the circle: so that it still covers all the inner ink even when shrunk to 0.42 × (1 - 0.12) times
    static let pupilBoard: CGFloat = 2.4
    private static var cache: [Int: CGImage] = [:]
    static var paintMs: [String: Double] = [:] // For checking performance: the time taken to draw one image

    /// One image of px × px pixels (drawn only once per size). ringTex / discTex / scratchTex from the mockup page are carried over as they were.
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

    /// White in the same shape (the small folded circle)
    private static func whiten(_ g: CGImage) -> CGImage? {
        guard let c = CGContext(data: nil, width: g.width, height: g.height, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let r = CGRect(x: 0, y: 0, width: g.width, height: g.height)
        c.draw(g, in: r); c.setBlendMode(.sourceIn); c.setFillColor(red: 1, green: 1, blue: 1, alpha: 1); c.fill(r)
        return c.makeImage()
    }

    /// Plate that masks the ring: an opaque plate 1.5 times the size, with only the scratches in the middle cut out (large, so the corners don't come up empty when rotated)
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

    /// Pupil mask plate: an uneven hole with blurred edges in the middle of an opaque plate pupilBoard times larger than the circle (pupilTex in the mockup).
    /// Shrinking this plate makes the hole smaller, so the white center narrows like a pupil.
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

    // Same random number generator as the mockup (mulberry32)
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
    // Smooth 1D noise (64 values joined together)
    struct Noise {
        var v: [Double]
        init(_ seed: Int) { var r = Rng(seed); v = (0..<64).map { _ in r.next() } }
        func at(_ x0: Double) -> Double {
            let n = 64.0, x = (x0.truncatingRemainder(dividingBy: n) + n).truncatingRemainder(dividingBy: n)
            let i = Int(floor(x)), f = x - floor(x), s = f * f * (3 - 2 * f)
            return v[i % 64] * (1 - s) + v[(i + 1) % 64] * s
        }
    }

    /// The brush hairs of one stroke: each hair carries a different amount of ink, and where the ink runs short it breaks off, leaving white scratches (flying white). Sizes are given as ratios relative to TEX(440).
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
        c.translateBy(x: 0, y: CGFloat(px)); c.scaleBy(x: 1, y: -1) // Same orientation as the canvas (y points down)
        c.setLineCap(.round)
        let TEX = 440.0, C = TEX / 2, k = Double(px) / TEX, TAU = Double.pi * 2
        // How many segments to draw each brush hair in: fewer for small circles (faster, with no visible difference)
        let steps = max(90, min(300, Int(Double(px) * 1.4)))
        switch kind {
        case .ring:
            bristleArc(c, k: k, cx: C, cy: C, R: TEX * 0.32, W: TEX * 0.17, a0: -1.9, sweep: TAU * 0.9, n: px < 100 ? 30 : 48, seed: 3, dry: 0.85, wob: 0.1, steps: steps)
        case .fill:
            // Ink that fills up inside the ring (mockup fillTex(61)). 2026-12-07, user: less black, more white:
            // a pale base + three dry-brush strokes + twenty-six white scratches. The white pupil in the center is cut out by pupilMask.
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
            // The ring's scratches use seed 5, the scratches rotating over the inner ink use seed 9 (mockup scratchTex)
            let seed = (kind == .scratch || kind == .scratchMask) ? 5 : 9
            var r = Rng(seed)
            for i in 0..<7 {
                let R = TEX * (0.1 + 0.26 * r.next()), w = TEX * (0.015 + 0.03 * r.next()), a0 = r.next() * TAU, sw = TAU * (0.12 + 0.3 * r.next())
                bristleArc(c, k: k, cx: C, cy: C, R: R, W: w, a0: a0, sweep: sw, n: 9, seed: seed + i * 5, dry: 1.4, alpha: 0.95, rough: 1.6, steps: steps)
            }
        }
        return c.makeImage()
    }

    /// Slow sway (sw in mockup 17): a wave that keeps only the broad flow of speech, 0–1. 2026-12-07, user: make it a swaying shape. Both frequencies are multiples of 1/30 (10/30, 17/30), so it joins up exactly every 30 seconds; 30 seconds' worth is sampled in advance and repeated.
    static let swellPeriod = 30.0
    static func swell(_ t: Double, _ ph: Double = 0) -> Double {
        let tau = Double.pi * 2
        return 0.5 + 0.5 * (0.6 * sin(tau * 10 / 30 * t + ph) + 0.4 * sin(tau * 17 / 30 * t + 1.7 + ph * 1.3))
    }
    /// The ring's brush path (same values as the bristleArc that drew ring): 0.9 of a turn from head angle -1.9 in the direction of decreasing canvas angle, radius 0.32
    static let headAngle = -1.9, sweepTurns = 0.9, ringRadius: CGFloat = 0.32
}

/// Aide's ink wash circle. mode: idle · listening · thinking · working · tool · speaking.
/// 2026-12-06, reason: if it stays still while I'm speaking or typing, it seems like it isn't listening → while listening · typing, it grows and shrinks as if breathing
/// (bigger when the voice is louder) and the stroke thickens. 2026-12-07: black and white, rest = a ring soaking in, answering = the brush path opens from the tail while it rotates and sways (mockup 17, option 3).
/// 2026-12-07, user: don't waste CPU: the brush marks are a fixed picture drawn once in advance, and the movement (shadow spreading, scratch rotation,
/// swaying, breathing) is run by Core Animation in the window server. The app only works when the mode changes. When the window isn't visible, the animations are removed.
struct EnsoView: NSViewRepresentable {
    var mode: String
    var level: Double = 0
    var size: CGFloat = 72
    var typing = false // Text is being written in the compose box: alive, the same as listening
    var white = false // Small collapsed circle: white instead of ink (2026-12-06, user)
    var idleTurn: Double? = nil // (For the old rotation, no longer used: the circle doesn't rotate, it spreads)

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
    // root > voiceGroup (voice volume) > swayGroup (sway) > spin (clockwise rotation while speaking) > inkGroup · ringGroup
    private let ringGroup = CALayer(), voiceGroup = CALayer(), swayGroup = CALayer(), spin = CALayer()
    private let shadows = [CALayer(), CALayer()], thick = [CALayer(), CALayer()]
    private let main = CALayer(), mask = CALayer()
    // Ring that opens from the tail while speaking: openBox (openPath, a mask of a line drawn along the brush path) > openRing (same ring + same scratch mask)
    private let openBox = CALayer(), openRing = CALayer(), openMask = CALayer(), openPath = CAShapeLayer()
    // Ink that fills up inside the ring while speaking: inkGroup (center emptied by the pupil mask plate) > ink (rotating scratch mask)
    private let inkGroup = CALayer(), ink = CALayer(), inkScratch = CALayer(), pupilBox = CALayer(), pupil = CALayer()
    private var spinAngle: Double = 0 // Where it stopped (the next time it speaks, it continues rotating from here)
    static let inkTone: Float = 0.85 // Density of the filled-in ink (mockup FILL)
    // Timings from mockup 17 (seconds)
    static let fade = 0.35, open = 1.9, widenAt = 0.2, widen = 2.6, inkAt = 1.2, inkIn = 1.4, out = 1.0, turn = 14.0
    static let paleTone: Float = 0.2 // Density of the ring that has receded at the start of speech
    static let bandMin: CGFloat = 0.024, bandMax: CGFloat = 0.68 // Thickness of the opening brush path (ratio to the circle's diameter: twice the mockup's HMIN·HMAX)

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
        spin.addSublayer(inkGroup) // The ink goes under the ring
        spin.addSublayer(ringGroup)
        for l in shadows + thick { fill(l, ring); l.opacity = 0; ringGroup.addSublayer(l) }
        fill(main, ring)
        let scratchMask = Enso.image(.scratchMask, pt: size)
        mask.frame = b.insetBy(dx: -size * 0.25, dy: -size * 0.25)
        mask.contents = scratchMask; mask.contentsGravity = .resize
        main.mask = mask
        ringGroup.addSublayer(main)
        // The opening ring: same picture as the ring, same scratches. The mask is a line drawn from tail to head (clockwise; screen y points up, so in the direction of decreasing angle)
        fill(openRing, ring)
        openMask.frame = mask.frame; openMask.contents = scratchMask; openMask.contentsGravity = .resize
        openRing.mask = openMask
        openBox.addSublayer(openRing)
        let c = CGPoint(x: size / 2, y: size / 2), r = Enso.ringRadius * size
        let head = -Enso.headAngle, tail = head + 2 * Double.pi * Enso.sweepTurns // Canvas angle (y down) → screen angle (y up)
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
        if abs(l - level) > 0.02 || changed { // Voice volume: only when it changes (the mic level is a value SwiftUI already sends)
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

    // Start of speech (mockup 17, option 3): animations that run only once. The model values are set to the end values, and the animations start from the initial values (fillMode backwards).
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

    // End of speech: it returns to the full ring and the inner ink drains. The rotation slowly comes to rest from where it is.
    private func speakOut() {
        for l in [main, openBox, openPath, inkGroup, pupilBox] as [CALayer] { l.removeAnimation(forKey: "in-opacity") }
        openPath.removeAllAnimations(); pupilBox.removeAllAnimations()
        CATransaction.begin(); CATransaction.setAnimationDuration(Self.out)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
        main.opacity = 1; openBox.opacity = 0; inkGroup.opacity = 0
        pupilBox.transform = CATransform3DIdentity
        CATransaction.commit()
        let cur = holdSpin()
        let stopAt = cur - 2 * Double.pi / Self.turn * Self.out / 2 // Slows down evenly from the same speed and stops
        let a = CABasicAnimation(keyPath: "transform.rotation.z")
        a.fromValue = cur; a.toValue = stopAt; a.duration = Self.out; a.timingFunction = CAMediaTimingFunction(name: .easeOut)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        spin.transform = CATransform3DMakeRotation(CGFloat(stopAt), 0, 0, 1); spinAngle = stopAt
        CATransaction.commit()
        spin.add(a, forKey: "settle")
    }

    /// If it is rotating, pins the currently visible angle as the model value and removes the rotation (so that removing it doesn't make it jump out of place)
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

    // Runs only while the window is visible (if it is collapsed, hidden, or covered, the animations are removed so the window server rests too)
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
        // Leaves the one-time start · end of speech (ink filling, pupil, brush path opening, rotation stopping) untouched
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
            // One turn clockwise every 14 seconds, continuing from where it stopped (screen y points up, so − is clockwise)
            spin.removeAnimation(forKey: "settle")
            let t = CABasicAnimation(keyPath: "transform.rotation.z")
            t.fromValue = spinAngle; t.toValue = spinAngle - 2 * Double.pi; t.duration = Self.turn
            t.repeatCount = .infinity; t.beginTime = now; t.isRemovedOnCompletion = false
            spin.add(t, forKey: "turn")
            // Deep sway: width · height scale in alternation within 5%, tilt within ±0.025 radians. 30 seconds' worth is sampled every 1/10 second in advance and repeated.
            // The first value is subtracted so it starts at exactly 1 (in place) and doesn't jump. The inner pupil breathes with the same wave.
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
        // The ring's faint shadow: spreads outward and disappears (two layers are staggered so one is always spreading).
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
        // The white scratches in the ring shift position very slowly (counterclockwise, one turn every 55 seconds). In screen coordinates y points up, so + is counterclockwise.
        // The opening ring's scratches rotate to the same beat, so the scratches of the silver ring and the ink ring overlap.
        for m in [mask, openMask] { m.add(anim("transform.rotation.z", [0, 2 * Double.pi], 55), forKey: "turn") }
        if state == .hearing { // Breath: once every 1.6 seconds
            let br: [Double] = ps.map { (u: Double) -> Double in 0.995 + 0.025 * sin(u * 2 * Double.pi) }
            ringGroup.add(anim("transform.scale", br, 1.6), forKey: "breath")
            thick[0].add(anim("transform.scale", [0.987, 0.955, 0.987], 1.6), forKey: "t")
            thick[1].add(anim("transform.scale", [1.013, 1.045, 1.013], 1.6), forKey: "t")
        }
    }
}

/// The role's soul color (same as GAT.SOUL in gat.js): the role name text and the dot on the Continue button.
/// PM is Aide itself, so it is black (Aide is black and white · silver, 2026-12-07, reason: yellow is not brought back).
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

/// One name tag line (2026-12-06, user): text only, no color marker. A role box reads "Coder at <project>", an Aide box shows just the project.
/// The role name is text in the same color as its gat, the project is gray. The model is placed separately in the box's top right corner.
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

// MARK: - Spirit flame wearing a gat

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
    /// Resources/gat inside the app (put there by build-app.sh). When run outside the app, helper/assets/gat in the repository.
    static let dir: URL? = {
        if let r = Bundle.main.resourceURL?.appendingPathComponent("gat"), FileManager.default.fileExists(atPath: r.path) { return r }
        let dev = URL(fileURLWithPath: projectDir).appendingPathComponent("helper/assets/gat")
        return FileManager.default.fileExists(atPath: dev.path) ? dev : nil
    }()

    /// Role name → name of the baked image (same as GAT.key in gat.js)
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

    /// The baked images carry the role color. Only Aide itself (PM) is changed to black and white. Done just once, when loading (transparency is unchanged).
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

/// One role's spirit flame wearing a gat. state: rest · think · speak. size = the pt taken up by the mockup's picture width (116 units).
/// The tail flows down beyond size (it only occupies a size × size space).
struct GatView: View {
    var role: String
    var state: String = "rest"
    var size: CGFloat = 44
    var mono = false // Aide's own box ("PM at Aide")

    var body: some View {
        let name = "\(Gat.key(role))-\(state)"
        let fr = Gat.sheet(name, mono: mono || Gat.key(role) == "pm")
        let m = Gat.meta
        let k = size / 116 // One mockup unit = k pt
        let w = CGFloat(m?.box[2] ?? 140) * k, h = CGFloat(m?.box[3] ?? 152) * k
        // Places the center (0, 5) of the mockup viewBox(-58 -50 116 110) at the center of the space
        let dy = (CGFloat((m?.box[1] ?? -56) + (m?.box[3] ?? 152) / 2) - 5) * k
        let fps = m?.fps ?? 12
        // Rest is a single frame: the clock isn't run (0 CPU while resting)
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
