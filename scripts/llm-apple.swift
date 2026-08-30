// S30-1: Apple Foundation Models(Apple Intelligence)LLMヘルパー(macOS 26+)
//
// プロトコル:
//   llm-apple probe
//     → {"available":true} / {"available":false,"reason":"appleIntelligenceNotEnabled"}
//   llm-apple serve
//     stdin  : NDJSON {"id":1,"system":"...","prompt":"...","maxTokens":600,"temperature":0.3}
//              {"id":1,"cancel":true} で生成中断
//     stdout : NDJSON {"type":"ready"} → {"id":1,"delta":"..."}* → {"id":1,"done":true}
//              失敗は {"id":1,"error":"..."}(コンテキスト超過・ガードレール等)
//
// 設計メモ:
// - リクエストごとに LanguageModelSession(instructions:) を新規作成(会話状態を持たない)。
//   並行リクエストは各自のTaskで処理し、FM側の直列化はOSに委ねる。
// - streamResponseのスナップショットは累積文字列。前回との差分をdeltaで送る
//   (Simul翻訳の逐次表示が消費者にいるため全文返しではなくストリーミング必須)。
// - stdinのEOFでは実行中ジョブをドレインしてからexit(tts-appleで学んだ早すぎるexit対策)。

import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// build-native-llm-apple.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledLlmAppleSourceSha256 = "__LLM_APPLE_SOURCE_SHA256__"
private let llmAppleBehaviorMarker = "jido.native.llm-apple.lineage.v1"

let emitLock = NSLock()
func emitLine(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  emitLock.lock()
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
  emitLock.unlock()
}

@available(macOS 26.0, *)
func availabilityReason() -> String? {
  switch SystemLanguageModel.default.availability {
  case .available:
    return nil
  case .unavailable(let reason):
    switch reason {
    case .deviceNotEligible: return "deviceNotEligible"
    case .appleIntelligenceNotEnabled: return "appleIntelligenceNotEnabled"
    case .modelNotReady: return "modelNotReady"
    @unknown default: return "unavailable"
    }
  }
}

/// 実行中Taskの台帳。readLineスレッドとTask完了の双方から触るためロックで守る。
final class JobTable {
  private let lock = NSLock()
  private var jobs: [Int: Task<Void, Never>] = [:]
  private var eof = false

  func add(_ id: Int, _ task: Task<Void, Never>) {
    lock.lock()
    jobs[id] = task
    lock.unlock()
  }

  func remove(_ id: Int) {
    lock.lock()
    jobs[id] = nil
    let shouldExit = eof && jobs.isEmpty
    lock.unlock()
    if shouldExit { exit(0) }
  }

  func cancel(_ id: Int) {
    lock.lock()
    let task = jobs[id]
    lock.unlock()
    task?.cancel()
  }

  func markEof() {
    lock.lock()
    eof = true
    let shouldExit = jobs.isEmpty
    lock.unlock()
    if shouldExit { exit(0) }
  }
}

@available(macOS 26.0, *)
func handleRequest(id: Int, system: String, prompt: String, maxTokens: Int?, temperature: Double?) async {
  do {
    let session = system.isEmpty
      ? LanguageModelSession()
      : LanguageModelSession(instructions: system)
    let options = GenerationOptions(temperature: temperature, maximumResponseTokens: maxTokens)
    let stream = session.streamResponse(to: prompt, options: options)
    var previous = ""
    for try await snapshot in stream {
      let full = snapshot.content
      // スナップショットは通常追記のみ。万一巻き戻ったら全文を送り直す(TS側はdeltaを連結するだけ)
      let delta = full.hasPrefix(previous) ? String(full.dropFirst(previous.count)) : full
      previous = full.hasPrefix(previous) ? full : previous + full
      if !delta.isEmpty {
        emitLine(["id": id, "delta": delta])
      }
    }
    emitLine(["id": id, "done": true])
  } catch is CancellationError {
    emitLine(["id": id, "error": "cancelled"])
  } catch {
    emitLine(["id": id, "error": error.localizedDescription])
  }
}

@available(macOS 26.0, *)
func runServe() {
  if let reason = availabilityReason() {
    emitLine(["type": "error", "message": "FoundationModels unavailable: \(reason)"])
    exit(2)
  }
  // モデルの事前ロード(初回応答の数秒待ちを避ける)。失敗しても致命ではない
  LanguageModelSession().prewarm()
  let jobs = JobTable()
  emitLine(["type": "ready"])
  while let line = readLine(strippingNewline: true) {
    guard !line.isEmpty,
          let data = line.data(using: .utf8),
          let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = request["id"] as? Int else {
      continue
    }
    if request["cancel"] as? Bool == true {
      jobs.cancel(id)
      continue
    }
    guard let prompt = request["prompt"] as? String else {
      emitLine(["id": id, "error": "prompt missing"])
      continue
    }
    let system = request["system"] as? String ?? ""
    let maxTokens = request["maxTokens"] as? Int
    let temperature = request["temperature"] as? Double
    let task = Task {
      await handleRequest(
        id: id, system: system, prompt: prompt, maxTokens: maxTokens, temperature: temperature)
      jobs.remove(id)
    }
    jobs.add(id, task)
  }
  jobs.markEof()
  // EOF後は実行中ジョブのdoneでexit(0)される。ジョブ0なら即終了済み
  dispatchMain()
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let mode = arguments.first else {
  FileHandle.standardError.write("usage: llm-apple probe | serve\n".data(using: .utf8)!)
  exit(64)
}

if #available(macOS 26.0, *) {
  switch mode {
  case "source-sha256":
    print("\(compiledLlmAppleSourceSha256) \(llmAppleBehaviorMarker)")
    exit(0)
  case "probe":
    if let reason = availabilityReason() {
      emitLine(["available": false, "reason": reason])
    } else {
      emitLine(["available": true])
    }
    exit(0)
  case "serve":
    runServe()
  default:
    FileHandle.standardError.write("unknown mode: \(mode)\n".data(using: .utf8)!)
    exit(64)
  }
} else {
  if mode == "source-sha256" {
    print("\(compiledLlmAppleSourceSha256) \(llmAppleBehaviorMarker)")
    exit(0)
  }
  if mode == "probe" {
    emitLine(["available": false, "reason": "osTooOld"])
    exit(0)
  }
  emitLine(["type": "error", "message": "FoundationModels requires macOS 26+"])
  exit(2)
}
