import SwiftUI

/// Test hook (helper/tests/run.sh): when `maker` is set, every card carries an empty AppKit view behind it,
/// so the test can read where each card is drawn in each frame of an animation. In the app `maker` is nil: nothing is added.
enum CardProbe {
    static var maker: ((String) -> NSView)?
}
private struct ProbeView: NSViewRepresentable {
    let name: String
    let make: (String) -> NSView
    func makeNSView(context: Context) -> NSView { make(name) }
    func updateNSView(_ view: NSView, context: Context) {}
}
extension View {
    @ViewBuilder func cardProbe(_ name: String) -> some View {
        if let make = CardProbe.maker { background(ProbeView(name: name, make: make)) } else { self }
    }
}
