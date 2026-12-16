// 에이드 목소리의 하나뿐인 재생기 (2026-12-09, 이유: 한참 뒤 다시 말할 때 목소리가 겹친다).
// 예전에는 문장마다 afplay를 따로 띄우고, 다음 문장은 앞 afplay를 띄운 때부터 그 문장 길이만큼 지나면 틀었다. 앞 afplay가 소리를
// 늦게 시작하면(오래 쉰 뒤 처음 띄운 재생기) 그 끝과 다음 문장이 동시에 났다. 이 재생기는 플레이어 노드 하나에 문장을 줄 세워
// 붙여 트니, 두 문장이 동시에 소리 날 길이 없다. src/voice.ts가 띄우고 표준 입력으로 한 줄씩 받는다.
//   {"op":"play","id":7,"path":"/…/say-1.wav"}  → 줄 끝에 붙여 튼다
//   {"op":"stop"}                               → 틀던 것과 줄 선 것을 모두 멈춘다
// 표준 출력으로 한 줄씩 알린다: {"ready":true} · {"start":7,"at":<epoch ms>} · {"end":7} · {"error":7,"why":"…"}
// 시험: scripts/test-voice-one.mts
import AVFoundation
import Foundation

let engine = AVAudioEngine()
let node = AVAudioPlayerNode()
engine.attach(node)
var format: AVAudioFormat? = nil
var queued: [Int] = []   // 줄 선 문장 (맨 앞이 지금 소리 나는 문장)
var epoch = 0            // stop마다 올린다: 멈춘 뒤 늦게 오는 끝 알림은 버린다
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
    // 소리 모양이 바뀌면 조용할 때만 다시 잇는다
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

// 출력 장치가 바뀌면(이어폰 연결 등) 엔진이 멈춘다: 줄 선 것은 끝난 것으로 알리고 다음 문장에서 다시 켠다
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
