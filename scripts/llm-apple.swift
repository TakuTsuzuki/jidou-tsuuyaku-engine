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
@Generable
struct MinutesEntry {
  @Guide(description: "One concrete statement in the requested output language, without repetition")
  var text: String
  var speaker: String
  @Guide(.minimumCount(1), .maximumCount(20))
  var evidenceIds: [String]
}

@available(macOS 26.0, *)
@Generable
struct MinutesTopic {
  @Guide(description: "Specific topic name in the requested output language")
  var title: String
  @Guide(description: "Explain the actual facts in 1-2 concise sentences in the requested output language: the specific proposal, reasons, outcome or uncertainty. Preserve numbers and deadlines. Do NOT say progress or details are unknown when the evidence provides them. Do NOT invent work already in progress.")
  var summary: String
  @Guide(.minimumCount(1), .maximumCount(20))
  var evidenceIds: [String]
  @Guide(description: "Concrete reasons or explanations supported by the evidence")
  @Guide(.maximumCount(2))
  var details: [MinutesEntry]
}

@available(macOS 26.0, *)
@Generable
struct MinutesAction {
  @Guide(description: "Concrete work to do, written in the requested output language. Translate source-language sentences; preserve only names and quoted terms.")
  var text: String
  var speaker: String
  @Guide(description: "Actual task owner from evidence, or 未定")
  var owner: String
  @Guide(description: "Copy the exact deadline phrase from the evidence, e.g. 金曜日. NEVER calculate dates or invent a time. 未定 if absent.")
  var deadline: String
  @Guide(.minimumCount(1), .maximumCount(20))
  var evidenceIds: [String]
}

@available(macOS 26.0, *)
@Generable
struct StructuredMinutes {
  @Guide(description: "Concrete work someone commits to or requests, including preparation. Include who and when. An action mentioned in a topic must ALSO appear here. Empty only if nobody has work to do.")
  @Guide(.maximumCount(3))
  var actions: [MinutesAction]
  @Guide(description: "Explicitly agreed choices only. Not yet decided, tentative proposals, questions and acknowledgments are NEVER decisions.")
  @Guide(.maximumCount(3))
  var decisions: [MinutesEntry]
  @Guide(description: "Issues still unresolved, including undecided costs or conditions stated without a question mark. Exclude questions already answered.")
  @Guide(.maximumCount(3))
  var questions: [MinutesEntry]
  @Guide(description: "Substantive topics only. Neutral titles must not imply agreement if still undecided. Empty for acknowledgments alone.")
  @Guide(.maximumCount(4))
  var sections: [MinutesTopic]
}

@available(macOS 26.0, *)
@Generable
struct MinutesEditCheck {
  @Guide(description: "Explicit retraction or changed commitment only, written in the requested output language; at most 80 characters")
  var statement: String
  @Guide(.maximumCount(4))
  var sourceIds: [String]
}
@available(macOS 26.0, *)
@Generable
struct MinutesEdit {
  @Guide(description: "A concise overview in the requested language, at most 200 characters")
  var overview: String
  @Guide(description: "Only explicit retractions or changed commitments; ordinary explanations are not checks. Empty is normal")
  @Guide(.maximumCount(2))
  var checks: [MinutesEditCheck]
}
// MINUTES-REBUILD §3.3: 端末内の詳細議事録 v2。小さなモデルへ小さな仕事だけを渡す。
@available(macOS 26.0, *)
@Generable
struct MinutesWindowV2 {
  @Guide(description: "Topic of this part as a noun phrase of at most 20 characters in the requested language")
  var title: String
  @Guide(description: "3-4 sentences in the requested language: who explained or proposed what, why, with numbers, conditions and the outcome. Use participant names")
  var summary: String
  @Guide(description: "Concrete facts from this part (names, numbers, methods, conditions, reasons) not already in the summary, one short sentence each")
  @Guide(.maximumCount(6))
  var facts: [String]
  @Guide(description: "True only if this whole part is private small talk such as family, health or greetings")
  var offTopic: Bool
  @Guide(description: "Things the participants explicitly agreed. Proposals are NOT agreements. Empty is normal")
  @Guide(.maximumCount(2))
  var agreed: [String]
  @Guide(description: "Issues explicitly left undecided. Empty is normal")
  @Guide(.maximumCount(2))
  var open: [String]
}

@available(macOS 26.0, *)
@Generable
struct SameTopicV2 {
  @Guide(description: "True if part B continues the same topic as part A")
  var same: Bool
}

@available(macOS 26.0, *)
@Generable
struct MinutesTopicV2 {
  @Guide(description: "Topic title as a neutral noun phrase of at most 25 characters in the requested language")
  var title: String
  @Guide(description: "3-5 sentences in the requested language covering who proposed or explained what, reasons, numbers and the outcome. No repetition")
  var summary: String
}

@available(macOS 26.0, *)
@Generable
struct ActionCheckV2 {
  @Guide(description: "True only if the target turn promises work to do after the meeting, or asks the other person to do work after the meeting")
  var isCommitment: Bool
  @Guide(description: "speaker if the speaker of the target turn will do the work; other if the speaker asks the other person to do it", .anyOf(["speaker", "other"]))
  var doer: String
  @Guide(description: "The work as a short verb phrase of at most 30 characters in the requested language, without fillers")
  var task: String
  @Guide(description: "Copy the deadline phrase from the transcript, or 未定")
  var deadline: String
}

@available(macOS 26.0, *)
@Generable
struct MinutesCheck {
  var supported: Bool
  @Guide(description: "Short source-grounded explanation in the requested language")
  var explanation: String
}

@available(macOS 26.0, *)
func emitStructured<T: Generable>(_ type: T.Type, id: Int, session: LanguageModelSession, prompt: String, options: GenerationOptions) async throws {
  let stream = session.streamResponse(to: prompt, generating: type, includeSchemaInPrompt: true, options: options)
  var latest = ""
  for try await snapshot in stream {
    latest = snapshot.rawContent.jsonString
    emitLine(["id": id, "delta": ""])
  }
  let complete = try T(GeneratedContent(json: latest))
  emitLine(["id": id, "delta": complete.generatedContent.jsonString])
  emitLine(["id": id, "done": true])
}

/// MINUTES-REBUILD §3.3 の schema。対象外の名前なら false(従来の分岐へ)
@available(macOS 26.0, *)
func respondStructuredV2(_ name: String, id: Int, session: LanguageModelSession, prompt: String, options: GenerationOptions) async throws -> Bool {
  switch name {
  case "minutes-window-v2": try await emitStructured(MinutesWindowV2.self, id: id, session: session, prompt: prompt, options: options)
  case "minutes-same-topic-v2": try await emitStructured(SameTopicV2.self, id: id, session: session, prompt: prompt, options: options)
  case "minutes-topic-v2": try await emitStructured(MinutesTopicV2.self, id: id, session: session, prompt: prompt, options: options)
  case "minutes-action-check-v2": try await emitStructured(ActionCheckV2.self, id: id, session: session, prompt: prompt, options: options)
  default: return false
  }
  return true
}

@available(macOS 26.0, *)
func handleRequest(id: Int, system: String, prompt: String, maxTokens: Int?, temperature: Double?, structuredOutput: String?) async {
  do {
    let session = system.isEmpty
      ? LanguageModelSession()
      : LanguageModelSession(instructions: system)
    let options = GenerationOptions(temperature: temperature, maximumResponseTokens: maxTokens)
    if structuredOutput == "minutes-v1" {
      // Guided decoding and the schema together keep the result structurally complete.
      let stream = session.streamResponse(to: prompt, generating: StructuredMinutes.self,
        includeSchemaInPrompt: true, options: options)
      var latest = ""
      for try await snapshot in stream {
        // Typed partial snapshots may revise earlier fields. Never concatenate
        // them. Empty deltas keep the client's inactivity deadline alive.
        latest = snapshot.rawContent.jsonString
        emitLine(["id": id, "delta": ""])
      }
      let complete = try StructuredMinutes(GeneratedContent(json: latest))
      emitLine(["id": id, "delta": complete.generatedContent.jsonString])
      emitLine(["id": id, "done": true])
      return
    }
    if structuredOutput == "minutes-edit-v1" {
      let stream = session.streamResponse(to: prompt, generating: MinutesEdit.self,
        includeSchemaInPrompt: true, options: options)
      var latest = ""
      for try await snapshot in stream {
        latest = snapshot.rawContent.jsonString
        emitLine(["id": id, "delta": ""])
      }
      let complete = try MinutesEdit(GeneratedContent(json: latest))
      emitLine(["id": id, "delta": complete.generatedContent.jsonString])
      emitLine(["id": id, "done": true])
      return
    }
    if structuredOutput == "minutes-check-v1" {
      let stream = session.streamResponse(to: prompt, generating: MinutesCheck.self,
        includeSchemaInPrompt: true, options: options)
      var latest = ""
      for try await snapshot in stream {
        latest = snapshot.rawContent.jsonString
        emitLine(["id": id, "delta": ""])
      }
      let complete = try MinutesCheck(GeneratedContent(json: latest))
      emitLine(["id": id, "delta": complete.generatedContent.jsonString])
      emitLine(["id": id, "done": true])
      return
    }
    if let v2 = structuredOutput, try await respondStructuredV2(v2, id: id, session: session, prompt: prompt, options: options) {
      return
    }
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
        id: id, system: system, prompt: prompt, maxTokens: maxTokens, temperature: temperature,
        structuredOutput: request["structuredOutput"] as? String)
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
