// The one and only player for Aide's voice (2026-12-09, reason: voices overlap when speaking again after a long while).
// Previously a separate afplay was launched for each sentence, and the next sentence was played once that sentence's length had passed since the previous afplay was launched. If the previous afplay started its sound
// late (the first player launched after a long rest), its end and the next sentence sounded at the same time. This player queues sentences onto a single player node
// and plays them back to back, so there is no way for two sentences to sound at once. src/voice.ts launches it, and it receives one line at a time on standard input.
//   {"op":"play","id":7,"path":"/…/say-1.wav"}  → appends to the end of the queue and plays
//   {"op":"stop"}                               → stops both what is playing and what is queued
// It reports one line at a time on standard output: {"ready":true} · {"start":7,"at":<epoch ms>} · {"end":7} · {"error":7,"why":"…"}
// Test: scripts/test-voice-one.mts
import AVFoundation
import Foundation

let engine = AVAudioEngine()
let node = AVAudioPlayerNode()
engine.attach(node)
var format: AVAudioFormat? = nil
var queued: [Int] = []   // Queued sentences (the first one is the sentence sounding now)
var epoch = 0            // Incremented on every stop: end notifications that arrive late after stopping are discarded
let q = DispatchQueue(label: "aide.player")

func tell(_ o: [String: Any]) {
  if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) {
    FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
  }
}
func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }

func play(_ id: Int, _ path: String) {
  guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path)) else { tell(["error": id, "why": "open"]); return }
  let f = file.processingFormat
  if format == nil || (queued.isEmpty && !(format!.isEqual(f))) {
    // If the audio format changes, reconnect only when it is quiet
    if engine.isRunning { node.stop(); engine.stop() }
    engine.connect(node, to: engine.mainMixerNode, format: f)
    format = f
  } else if !(format!.isEqual(f)) {
    tell(["error": id, "why": "format"]); return
  }
  if !engine.isRunning {
    do { try engine.start() } catch { tell(["error": id, "why": "engine"]); return }
  }
  let my = epoch
  let first = queued.isEmpty
  queued.append(id)
  node.scheduleFile(file, at: nil, completionCallbackType: .dataPlayedBack) { _ in
    q.async {
      guard my == epoch, queued.first == id else { return }
      queued.removeFirst()
      tell(["end": id])
      if let next = queued.first { tell(["start": next, "at": now()]) }
    }
  }
  if !node.isPlaying { node.play() }
  if first { tell(["start": id, "at": now()]) }
}

func stopAll() {
  epoch += 1
  queued.removeAll()
  node.stop()
}

// If the output device changes (connecting earphones, etc.), the engine stops: report the queued items as finished and start it again on the next sentence
NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
  q.async {
    let lost = queued
    stopAll()
    format = nil
    for id in lost { tell(["end": id]) }
  }
}

tell(["ready": true])
DispatchQueue.global().async {
  while let line = readLine() {
    guard let d = line.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
    q.sync {
      switch o["op"] as? String {
      case "play": if let id = o["id"] as? Int, let p = o["path"] as? String { play(id, p) }
      case "stop": stopAll()
      default: break
      }
    }
  }
  exit(0)
}
dispatchMain()
