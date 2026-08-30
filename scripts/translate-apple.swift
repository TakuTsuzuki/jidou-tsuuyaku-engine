// S27-7: Apple Translation.framework 翻訳ヘルパー(macOS 26+)
//
// プロトコル:
//   translate-apple probe ja:en ja:zh-Hans ...
//     → {"available":true,"pairs":{"ja:en":"installed"|"supported"|"unsupported",...}}
//   translate-apple serve
//     stdin  : NDJSON {"id":1,"source":"ja","target":"en","text":"..."}
//              S30-3: source="auto" は candidates(例 ["ja","en","zh-Hans"])から
//              NLLanguageRecognizer(オンデバイス)で原文言語を検出して翻訳する
//     stdout : NDJSON {"id":1,"text":"..."} / {"id":1,"error":"..."}
//     セッションは(source,target)ペアごとにキャッシュ。未導入資産はprepareTranslationで取得。
//
// 言語コードはLocale.Language識別子(ja / en / zh-Hans)。マッピングはTS側config(R23)。

import Foundation
import NaturalLanguage
#if canImport(Translation)
import Translation
#endif

// build-native-translate-apple.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledTranslateAppleSourceSha256 = "__TRANSLATE_APPLE_SOURCE_SHA256__"
private let translateAppleBehaviorMarker = "jido.native.translate-apple.lineage.v1"

func emitLine(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

@available(macOS 26.0, *)
func runProbe(pairs: [String]) async {
  let availability = LanguageAvailability()
  var result: [String: String] = [:]
  for pair in pairs {
    let parts = pair.split(separator: ":", maxSplits: 1).map(String.init)
    guard parts.count == 2 else {
      result[pair] = "invalid"
      continue
    }
    let status = await availability.status(
      from: Locale.Language(identifier: parts[0]),
      to: Locale.Language(identifier: parts[1])
    )
    switch status {
    case .installed: result[pair] = "installed"
    case .supported: result[pair] = "supported"
    default: result[pair] = "unsupported"
    }
  }
  emitLine(["available": true, "pairs": result])
}

@available(macOS 26.0, *)
func runPrepare(source: String, target: String) async {
  do {
    let session = TranslationSession(
      installedSource: Locale.Language(identifier: source),
      target: Locale.Language(identifier: target)
    )
    try await session.prepareTranslation()
    let status = await LanguageAvailability().status(
      from: Locale.Language(identifier: source),
      to: Locale.Language(identifier: target)
    )
    switch status {
    case .installed: emitLine(["status": "installed"])
    case .supported: emitLine(["status": "supported"])
    default: emitLine(["status": "unsupported"])
    }
  } catch {
    emitLine(["status": "unknown", "error": error.localizedDescription])
  }
}

@available(macOS 26.0, *)
actor SessionCache {
  private var sessions: [String: TranslationSession] = [:]

  func session(source: String, target: String) async throws -> TranslationSession {
    let key = "\(source):\(target)"
    if let cached = sessions[key] { return cached }
    let session = TranslationSession(
      installedSource: Locale.Language(identifier: source),
      target: Locale.Language(identifier: target)
    )
    // 資産未導入ならここで取得される(初回のみ)
    try await session.prepareTranslation()
    sessions[key] = session
    return session
  }
}

/// S30-3: source="auto"用のオンデバイス言語検出。候補(サポート言語)に制約して誤検出を抑える
func detectLanguage(text: String, candidates: [String]) -> String? {
  let recognizer = NLLanguageRecognizer()
  let languages = candidates.map { NLLanguage(rawValue: $0) }
  recognizer.languageConstraints = languages
  recognizer.processString(text)
  guard let dominant = recognizer.dominantLanguage else { return nil }
  // NLLanguageのrawValueはBCP47系(ja / en / zh-Hans)でLocale.Language識別子と互換
  return candidates.first { $0 == dominant.rawValue } ?? candidates.first {
    dominant.rawValue.hasPrefix($0) || $0.hasPrefix(dominant.rawValue)
  }
}

@available(macOS 26.0, *)
func runServe() async {
  let cache = SessionCache()
  emitLine(["type": "ready"])
  while let line = readLine(strippingNewline: true) {
    guard !line.isEmpty,
          let data = line.data(using: .utf8),
          let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = request["id"] as? Int,
          let source = request["source"] as? String,
          let target = request["target"] as? String,
          let text = request["text"] as? String else {
      continue
    }
    var resolvedSource = source
    if source == "auto" {
      let candidates = (request["candidates"] as? [String]) ?? []
      guard let detected = detectLanguage(text: text, candidates: candidates) else {
        emitLine(["id": id, "error": "language detection failed"])
        continue
      }
      resolvedSource = detected
    }
    if resolvedSource == target {
      // 検出言語=ターゲットなら翻訳不要(原文をそのまま返す)
      emitLine(["id": id, "text": text])
      continue
    }
    do {
      let session = try await cache.session(source: resolvedSource, target: target)
      let response = try await session.translate(text)
      emitLine(["id": id, "text": response.targetText])
    } catch {
      emitLine(["id": id, "error": error.localizedDescription])
    }
  }
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let mode = arguments.first else {
  FileHandle.standardError.write("usage: translate-apple probe <src:dst...> | serve\n".data(using: .utf8)!)
  exit(64)
}

Task {
  if #available(macOS 26.0, *) {
    switch mode {
    case "source-sha256":
      print("\(compiledTranslateAppleSourceSha256) \(translateAppleBehaviorMarker)")
    case "probe":
      await runProbe(pairs: Array(arguments.dropFirst()))
    case "serve":
      await runServe()
    case "prepare":
      guard arguments.count == 3 else {
        FileHandle.standardError.write("usage: translate-apple prepare <source> <target>\n".data(using: .utf8)!)
        exit(64)
      }
      await runPrepare(source: arguments[1], target: arguments[2])
    default:
      FileHandle.standardError.write("unknown mode: \(mode)\n".data(using: .utf8)!)
      exit(64)
    }
  } else {
    if mode == "source-sha256" {
      print("\(compiledTranslateAppleSourceSha256) \(translateAppleBehaviorMarker)")
    } else if mode == "probe" {
      emitLine(["available": false, "pairs": [String: String]()])
    } else {
      emitLine(["type": "error", "message": "Translation requires macOS 26+"])
      exit(2)
    }
  }
  exit(0)
}
// Translation frameworkはmainキューへコールバックを配送するため、
// semaphoreでmainスレッドを塞ぐとデッドロックする。dispatchMainでmainキューを回す
dispatchMain()
