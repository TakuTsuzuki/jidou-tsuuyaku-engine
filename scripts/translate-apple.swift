// S27-7: Apple Translation.framework 翻訳ヘルパー(macOS 26+)
//
// プロトコル:
//   translate-apple probe ja:en ja:zh-Hans ...
//     → {"available":true,"pairs":{"ja:en":"installed"|"supported"|"unsupported",...}}
//   translate-apple serve
//     stdin  : NDJSON {"id":1,"source":"ja","target":"en","text":"..."}
//              S30-3: source="auto" は candidates(例 ["ja","en","zh-Hans"])から
//              NLLanguageRecognizer(オンデバイス)で原文言語を検出して翻訳する
//     stdout : NDJSON {"id":1,"text":"..."} / {"id":1,"error":{code,phase,resolvedSource,target}}
//     セッションは(source,target)ペアごとにキャッシュ。未導入資産は自動取得しない。
//   translate-apple prepare <source> <target>
//     SwiftUIのsessionでOSの言語データ準備画面を表示する(利用者の明示操作専用)。
//   translate-apple prepare-check <source> <target>
//     同じUI経路のsession能力だけを検査する。prepareTranslation/翻訳/ダウンロードはしない。
//
// 言語コードはLocale.Language識別子(ja / en / zh-Hans)。マッピングはTS側config(R23)。

import Foundation
import NaturalLanguage
import AppKit
import SwiftUI
#if canImport(Translation)
import Translation
#endif

// build-native-translate-apple.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledTranslateAppleSourceSha256 = "__TRANSLATE_APPLE_SOURCE_SHA256__"
private let translateAppleBehaviorMarker = "jido.native.translate-apple.lineage.v1"
private let launchParentPid = getppid()

func emitLine(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

// Probe, explicit preparation, and translation must use the same assets.
// macOS 26.4 defaults to highFidelity; live captions require lowLatency.
@available(macOS 26.0, *)
func makeLanguageAvailability() -> LanguageAvailability {
  if #available(macOS 26.4, *) {
    return LanguageAvailability(preferredStrategy: .lowLatency)
  }
  return LanguageAvailability()
}

@available(macOS 26.0, *)
func makeTranslationConfiguration(source: Locale.Language, target: Locale.Language?) -> TranslationSession.Configuration {
  if #available(macOS 26.4, *) {
    return TranslationSession.Configuration(source: source, target: target, preferredStrategy: .lowLatency)
  }
  return TranslationSession.Configuration(source: source, target: target)
}

@available(macOS 26.0, *)
func makeInstalledTranslationSession(source: Locale.Language, target: Locale.Language?) -> TranslationSession {
  if #available(macOS 26.4, *) {
    return TranslationSession(installedSource: source, target: target, preferredStrategy: .lowLatency)
  }
  return TranslationSession(installedSource: source, target: target)
}

@available(macOS 26.0, *)
func runProbe(pairs: [String]) async {
  let availability = makeLanguageAvailability()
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

/// installedSource sessions cannot request downloads. A visible SwiftUI view owns
/// the system session for the complete permission/download interaction.
@available(macOS 26.0, *)
@MainActor
final class PreparationWindow: NSObject, NSWindowDelegate {
  private var window: NSWindow!
  private var session: TranslationSession?
  private var finished = false
  private var parentExit: DispatchSourceProcess?
  private var termination: DispatchSourceSignal?
  private let checkOnly: Bool

  init(source: String, target: String, checkOnly: Bool) {
    self.checkOnly = checkOnly
    super.init()
    let content = PreparationView(source: source, target: target, owner: self)
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 360, height: 150),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "自動通訳くん"
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.contentView = NSHostingView(rootView: content)
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    // The host may quit or its execFile timeout may terminate this child while
    // the system sheet is open. Neither case may leave an orphan preparation.
    guard launchParentPid > 1, getppid() == launchParentPid else {
      finish(["status": "unknown"])
      return
    }
    let parent = DispatchSource.makeProcessSource(identifier: launchParentPid, eventMask: .exit, queue: .main)
    parent.setEventHandler { [weak self] in self?.finish(["status": "unknown"]) }
    parent.resume()
    parentExit = parent
    signal(SIGTERM, SIG_IGN)
    let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    term.setEventHandler { [weak self] in self?.finish(["status": "unknown"]) }
    term.resume()
    termination = term
  }

  func prepare(using session: TranslationSession) async {
    guard self.session == nil, !finished else { return }
    self.session = session
    if checkOnly {
      var result: [String: Any] = ["canRequestDownloads": session.canRequestDownloads,
        "isReady": await session.isReady]
      if #available(macOS 26.4, *) {
        result["strategy"] = session.preferredStrategy == .highFidelity ? "highFidelity" : "lowLatency"
        let headless = makeInstalledTranslationSession(source: session.sourceLanguage!, target: session.targetLanguage)
        result["sameStrategyAsHeadless"] = session.preferredStrategy == headless.preferredStrategy
        result["sameStrategyAsAvailability"] = session.preferredStrategy == makeLanguageAvailability().preferredStrategy
      }
      finish(result)
      return
    }
    do {
      try await session.prepareTranslation()
      guard !finished else { return }
      finish(["status": await session.isReady ? "installed" : "supported"])
    } catch {
      finish(["status": "unknown"])
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    finish(["status": "unknown"])
    return false
  }

  private func finish(_ result: [String: Any]) {
    guard !finished else { return }
    finished = true
    session?.cancel()
    parentExit?.cancel()
    termination?.cancel()
    emitLine(result)
    // Exit before the view disappears: a SwiftUI session cannot be used after
    // its view is removed. Process exit also closes the system permission sheet.
    exit(0)
  }
}

@available(macOS 26.0, *)
struct PreparationView: View {
  let source: String
  let target: String
  let owner: PreparationWindow

  var body: some View {
    VStack(spacing: 20) {
      Text("\(Locale.current.localizedString(forLanguageCode: source) ?? source) → \(Locale.current.localizedString(forLanguageCode: target) ?? target)")
      ProgressView()
    }
    .frame(width: 360, height: 150)
    .translationTask(makeTranslationConfiguration(source: Locale.Language(identifier: source), target: Locale.Language(identifier: target))) { session in
      await owner.prepare(using: session)
    }
  }
}

@available(macOS 26.0, *)
actor SessionCache {
  private var sessions: [String: TranslationSession] = [:]

  func session(source: String, target: String) async throws -> TranslationSession {
    let key = "\(source):\(target)"
    if let cached = sessions[key] { return cached }
    let session = makeInstalledTranslationSession(
      source: Locale.Language(identifier: source),
      target: Locale.Language(identifier: target)
    )
    // installedSourceは既存資産専用。未導入時は失敗し、Settingsの明示prepareへ戻す。
    try await session.prepareTranslation()
    sessions[key] = session
    return session
  }
}

/// S30-3: source="auto"用のオンデバイス言語検出。候補(サポート言語)に制約して誤検出を抑える
private func languageHypothesis(text: String, candidates: [String]) -> (language: String, probability: Double)? {
  let recognizer = NLLanguageRecognizer()
  let languages = candidates.map { NLLanguage(rawValue: $0) }
  recognizer.languageConstraints = languages
  recognizer.processString(text)
  guard let dominant = recognizer.dominantLanguage else { return nil }
  // NLLanguageのrawValueはBCP47系(ja / en / zh-Hans)でLocale.Language識別子と互換
  guard let matched = candidates.first(where: { $0 == dominant.rawValue }) ?? candidates.first(where: {
    dominant.rawValue.hasPrefix($0) || $0.hasPrefix(dominant.rawValue)
  }) else { return nil }
  return (matched, recognizer.languageHypotheses(withMaximum: 1).values.first ?? 0)
}

private func proseScript(_ text: String) -> String? {
  let scripts = ["Latin", "Han", "Hiragana", "Katakana", "Hangul", "Arabic", "Devanagari"]
  let found = Set(scripts.filter { text.range(of: "\\p{script=\($0)}", options: .regularExpression) != nil }
    .map { ["Han", "Hiragana", "Katakana"].contains($0) ? "CJK" : $0 })
  return found.count == 1 ? found.first : nil
}

/// Context is generated prose from this section, never the transcript or a language guess from assets.
func detectLanguage(text: String, candidates: [String], context: String? = nil) -> String? {
  let field = languageHypothesis(text: text, candidates: candidates)
  guard let context, !context.isEmpty,
        text.unicodeScalars.filter({ CharacterSet.letters.contains($0) }).count <= 32,
        text.split(whereSeparator: { $0.isWhitespace }).count <= 4,
        let script = proseScript(text), proseScript(context) == script,
        context.unicodeScalars.filter({ CharacterSet.letters.contains($0) }).count >= 32,
        let surrounding = languageHypothesis(text: context, candidates: candidates),
        surrounding.probability >= 0.8 else { return field?.language }
  // Strong contrary evidence in the field wins, including genuine French in an English section.
  if let field, field.probability >= 0.8 && field.language != surrounding.language { return field.language }
  return surrounding.language
}

@available(macOS 26.0, *)
func translationErrorCode(_ error: Error) -> String {
  switch error {
  case TranslationError.notInstalled: return "not-installed"
  case TranslationError.unsupportedSourceLanguage: return "unsupported-source"
  case TranslationError.unsupportedTargetLanguage: return "unsupported-target"
  case TranslationError.unsupportedLanguagePairing: return "unsupported-pair"
  case TranslationError.unableToIdentifyLanguage: return "unidentified-language"
  case TranslationError.nothingToTranslate: return "nothing-to-translate"
  case TranslationError.alreadyCancelled: return "cancelled"
  case TranslationError.internalError: return "internal"
  default: return "unknown"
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
      guard let detected = detectLanguage(text: text, candidates: candidates, context: request["languageContext"] as? String) else {
        emitLine(["id": id, "error": ["code": "unidentified-language", "phase": "resolve", "target": target]])
        continue
      }
      resolvedSource = detected
    }
    if resolvedSource == target {
      // 検出言語=ターゲットなら翻訳不要(原文をそのまま返す)
      emitLine(["id": id, "text": text])
      continue
    }
    var phase = "prepare"
    do {
      let session = try await cache.session(source: resolvedSource, target: target)
      phase = "translate"
      let response = try await session.translate(text)
      emitLine(["id": id, "text": response.targetText])
    } catch {
      emitLine(["id": id, "error": ["code": translationErrorCode(error), "phase": phase,
        "resolvedSource": resolvedSource, "target": target]])
    }
  }
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let mode = arguments.first else {
  FileHandle.standardError.write("usage: translate-apple probe <src:dst...> | serve\n".data(using: .utf8)!)
  exit(64)
}

if mode == "prepare" || mode == "prepare-check" {
  guard arguments.count == 3 else {
    FileHandle.standardError.write("usage: translate-apple \(mode) <source> <target>\n".data(using: .utf8)!)
    exit(64)
  }
  if #available(macOS 26.0, *) {
    MainActor.assumeIsolated {
      let app = NSApplication.shared
      app.setActivationPolicy(.accessory)
      let preparation = PreparationWindow(source: arguments[1], target: arguments[2], checkOnly: mode == "prepare-check")
      withExtendedLifetime(preparation) { app.run() }
    }
  }
  emitLine(["status": "unknown"])
  exit(0)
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
