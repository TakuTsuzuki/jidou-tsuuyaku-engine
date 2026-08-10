// S27-1: Apple SpeechAnalyzer/SpeechTranscriber STTヘルパー(macOS 26+)
//
// 競合解析(Kanary.app)で判明した純正オンデバイスASRを、SttProviderインターフェースの
// 実装(src/main/pipeline/stt/appleSpeech.ts)から子プロセスとして使うためのCLI。
//
// プロトコル:
//   stt-apple probe ja-JP en-US zh-CN
//     → {"available":true,"supported":{"ja-JP":true,...},"installed":{...}} を1行出力して終了
//   stt-apple run --locale ja-JP [--control-fd 3]
//     stdin  : PCM16LE 16kHz mono の生ストリーム(フレーミングなし)
//     fd3    : 制御行 "flush"(現バッファを確定) / "quit"(finalizeして終了)
//     stdout : NDJSONイベント
//       {"type":"asset","state":"downloading"|"installed"}
//       {"type":"ready"}
//       {"type":"partial","text":"...","startMs":N,"endMs":N}
//       {"type":"final","text":"...","startMs":N,"endMs":N}
//       {"type":"error","message":"..."}
//
// 出力・時刻はストリーム先頭からのms。partial(volatile)は同一発話範囲を上書き更新し、
// finalで確定する(発話IDの採番はTS側)。

import AVFoundation
import CoreMedia
import Foundation
#if canImport(Speech)
import Speech
#endif

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func fail(_ message: String, code: Int32) -> Never {
  emit(["type": "error", "message": message])
  exit(code)
}

func msFrom(_ time: CMTime) -> Int {
  guard time.isNumeric else { return 0 }
  return Int((CMTimeGetSeconds(time) * 1000).rounded())
}

@available(macOS 26.0, *)
func matches(_ locale: Locale, _ identifier: String) -> Bool {
  locale.identifier(.bcp47).lowercased() == identifier.lowercased()
}

@available(macOS 26.0, *)
func runProbe(identifiers: [String]) async {
  let supported = await SpeechTranscriber.supportedLocales
  let installed = await SpeechTranscriber.installedLocales
  var supportedMap: [String: Bool] = [:]
  var installedMap: [String: Bool] = [:]
  for id in identifiers {
    supportedMap[id] = supported.contains { matches($0, id) }
    installedMap[id] = installed.contains { matches($0, id) }
  }
  emit(["available": true, "supported": supportedMap, "installed": installedMap])
}

/** キープアライブ用の供給時刻共有(reader/keepaliveスレッド間) */
final class FeedState: @unchecked Sendable {
  private let lock = NSLock()
  private var lastFeed = Date()
  private var finished = false

  func touch() {
    lock.lock()
    lastFeed = Date()
    lock.unlock()
  }

  func idleFor() -> TimeInterval {
    lock.lock()
    defer { lock.unlock() }
    return Date().timeIntervalSince(lastFeed)
  }

  func finish() {
    lock.lock()
    finished = true
    lock.unlock()
  }

  func isFinished() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return finished
  }
}

@available(macOS 26.0, *)
func runTranscribe(localeId: String, controlFd: Int32?) async {
  let locale = Locale(identifier: localeId)
  let supported = await SpeechTranscriber.supportedLocales
  guard supported.contains(where: { matches($0, localeId) }) else {
    fail("locale not supported: \(localeId)", code: 2)
  }

  let transcriber = SpeechTranscriber(
    locale: locale,
    transcriptionOptions: [],
    reportingOptions: [.volatileResults, .fastResults],
    attributeOptions: [.audioTimeRange]
  )

  // モデル資産が未導入なら取得(初回のみ。進捗はasset行で通知)
  let installed = await SpeechTranscriber.installedLocales
  if !installed.contains(where: { matches($0, localeId) }) {
    emit(["type": "asset", "state": "downloading"])
    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
      }
      emit(["type": "asset", "state": "installed"])
    } catch {
      fail("asset install failed: \(error.localizedDescription)", code: 3)
    }
  }

  guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
  else {
    fail("no compatible analyzer audio format", code: 4)
  }

  guard let inputFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true
  ), let converter = AVAudioConverter(from: inputFormat, to: analyzerFormat) else {
    fail("failed to build audio converter", code: 4)
  }

  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let (inputSequence, inputBuilder) = AsyncStream<AnalyzerInput>.makeStream()

  // 認識結果 → NDJSON
  let resultsTask = Task {
    do {
      for try await result in transcriber.results {
        let text = String(result.text.characters)
        if text.isEmpty { continue }
        emit([
          "type": result.isFinal ? "final" : "partial",
          "text": text,
          "startMs": msFrom(result.range.start),
          "endMs": msFrom(result.range.end)
        ])
      }
    } catch {
      emit(["type": "error", "message": "results stream failed: \(error.localizedDescription)"])
    }
  }

  do {
    try await analyzer.prepareToAnalyze(in: analyzerFormat)
    try await analyzer.start(inputSequence: inputSequence)
  } catch {
    fail("analyzer start failed: \(error.localizedDescription)", code: 5)
  }

  // 制御チャンネル(flush/quit)
  if let fd = controlFd {
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    Thread.detachNewThread {
      var buffer = Data()
      while true {
        let chunk = handle.availableData
        if chunk.isEmpty { break }
        buffer.append(chunk)
        while let nl = buffer.firstIndex(of: 0x0A) {
          let line = String(data: buffer[buffer.startIndex..<nl], encoding: .utf8)?
            .trimmingCharacters(in: .whitespaces) ?? ""
          buffer.removeSubrange(buffer.startIndex...nl)
          switch line {
          case "flush":
            Task { try? await analyzer.finalize(through: nil) }
          case "quit":
            Task {
              try? await analyzer.finalizeAndFinishThroughEndOfInput()
              inputBuilder.finish()
            }
          default:
            break
          }
        }
      }
    }
  }

  emit(["type": "ready"])

  // stdin: PCM16LE 16kHz mono → analyzerFormatへ変換して供給
  let stdinHandle = FileHandle.standardInput
  let chunkFrames: AVAudioFrameCount = 1600 // 100ms
  // analyzerFormatがInt16/16k/monoなら無変換で供給、それ以外はAVAudioConverter経由
  let directFeed =
    analyzerFormat.commonFormat == .pcmFormatInt16 &&
    analyzerFormat.sampleRate == 16000 &&
    analyzerFormat.channelCount == 1
  // S27-1: 無音キープアライブ。SpeechAnalyzerは供給が止まると解析が進まず、
  // ポーズ検出によるfinal確定も起きない(E2E注入・タップ無音停止で実測)。
  // 実マイクの連続ストリームと同じ意味論になるよう、供給が250ms途絶えたら
  // 100msのゼロPCMを注ぎ続ける
  let feedState = FeedState()
  let keepaliveTask = Task.detached {
    guard let silence = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: chunkFrames)
    else { return }
    silence.frameLength = chunkFrames
    if let channel = silence.int16ChannelData?[0] {
      memset(channel, 0, Int(chunkFrames) * 2)
    } else if let channel = silence.floatChannelData?[0] {
      memset(channel, 0, Int(chunkFrames) * 4)
    }
    while !feedState.isFinished() {
      try? await Task.sleep(nanoseconds: 100_000_000)
      if feedState.idleFor() > 0.25 {
        inputBuilder.yield(AnalyzerInput(buffer: silence))
      }
    }
  }

  let readTask = Task.detached {
    var fedFrames = 0
    while true {
      let data = stdinHandle.readData(ofLength: Int(chunkFrames) * 2)
      if data.isEmpty { break } // EOF
      feedState.touch()
      let frames = AVAudioFrameCount(data.count / 2)
      if directFeed {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: frames) else { continue }
        buffer.frameLength = frames
        data.withUnsafeBytes { raw in
          if let src = raw.baseAddress, let dst = buffer.int16ChannelData?[0] {
            memcpy(dst, src, Int(frames) * 2)
          }
        }
        fedFrames += Int(frames)
        inputBuilder.yield(AnalyzerInput(buffer: buffer))
        continue
      }
      guard let inBuffer = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: frames) else { continue }
      inBuffer.frameLength = frames
      data.withUnsafeBytes { raw in
        if let src = raw.baseAddress, let dst = inBuffer.int16ChannelData?[0] {
          memcpy(dst, src, Int(frames) * 2)
        }
      }
      let ratio = analyzerFormat.sampleRate / inputFormat.sampleRate
      let outCapacity = AVAudioFrameCount((Double(frames) * ratio).rounded(.up) + 32)
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: outCapacity) else { continue }
      var fed = false
      var conversionError: NSError?
      converter.convert(to: outBuffer, error: &conversionError) { _, status in
        if fed {
          status.pointee = .noDataNow
          return nil
        }
        fed = true
        status.pointee = .haveData
        return inBuffer
      }
      if let err = conversionError {
        FileHandle.standardError.write("conv err=\(err)\n".data(using:.utf8)!)
      }
      if conversionError == nil, outBuffer.frameLength > 0 {
        fedFrames += Int(outBuffer.frameLength)
        inputBuilder.yield(AnalyzerInput(buffer: outBuffer))
      }
    }
    // stdin EOF: キープアライブを止め、入力列を終端してから確定する
    // (finishThroughEndOfInputは入力終端を待つ)
    feedState.finish()
    inputBuilder.finish()
    do {
      try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      emit(["type": "error", "message": "finalize failed: \(error.localizedDescription)"])
    }
  }
  _ = keepaliveTask

  await readTask.value
  await resultsTask.value
}

// ---- エントリポイント ----

let arguments = Array(CommandLine.arguments.dropFirst())
guard let mode = arguments.first else {
  FileHandle.standardError.write("usage: stt-apple probe <bcp47...> | run --locale <bcp47> [--control-fd N]\n".data(using: .utf8)!)
  exit(64)
}

let semaphore = DispatchSemaphore(value: 0)
Task {
  if #available(macOS 26.0, *) {
    switch mode {
    case "probe":
      await runProbe(identifiers: Array(arguments.dropFirst()))
    case "run":
      var localeId: String?
      var controlFd: Int32?
      var index = 1
      while index < arguments.count {
        switch arguments[index] {
        case "--locale":
          index += 1
          localeId = index < arguments.count ? arguments[index] : nil
        case "--control-fd":
          index += 1
          controlFd = index < arguments.count ? Int32(arguments[index]) : nil
        default:
          break
        }
        index += 1
      }
      guard let localeId else { fail("missing --locale", code: 64) }
      await runTranscribe(localeId: localeId, controlFd: controlFd)
    default:
      fail("unknown mode: \(mode)", code: 64)
    }
  } else {
    if mode == "probe" {
      emit(["available": false, "supported": [String: Bool](), "installed": [String: Bool]()])
    } else {
      emit(["type": "error", "message": "SpeechAnalyzer requires macOS 26+"])
      exit(2)
    }
  }
  semaphore.signal()
}
semaphore.wait()
