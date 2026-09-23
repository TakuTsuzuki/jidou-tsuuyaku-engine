// Native streaming STT for macOS 26+.
//
// Protocol:
//   stt-apple probe <bcp47...>
//   stt-apple prepare --locale <bcp47>
//   stt-apple run --locale <bcp47> [--secondary-locale <bcp47>] --control-fd 3
//
// `run` accepts PCM16LE/16 kHz/mono on stdin and emits NDJSON on stdout.
// The optional control fd accepts {"type":"finalize","throughMs":1234} (all analyzers)
// and {"type":"finalize-secondary","throughMs":1234} (secondary only, S62-5).
// Asset installation is deliberately separate from run: starting a meeting must
// never wait for a model download.

@preconcurrency import AVFoundation
import CoreMedia
import Foundation
#if canImport(Speech)
import Speech
#endif

private let compiledSttAppleSourceSha256 = "__STT_APPLE_SOURCE_SHA256__"
private let sttAppleBehaviorMarker = "jido.native.stt-apple.streaming-v6"

private let outputLock = NSLock()

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8),
        let output = (line + "\n").data(using: .utf8) else { return }
  outputLock.lock()
  FileHandle.standardOutput.write(output)
  outputLock.unlock()
}

func fail(_ message: String, code: Int32) -> Never {
  emit(["type": "error", "message": message])
  exit(code)
}

func milliseconds(_ time: CMTime) -> Int {
  guard time.isNumeric else { return 0 }
  return max(0, Int((CMTimeGetSeconds(time) * 1000).rounded()))
}

@available(macOS 26.0, *)
func localeMatches(_ locale: Locale, identifier: String) -> Bool {
  locale.identifier(.bcp47).lowercased() == identifier.lowercased()
}

@available(macOS 26.0, *)
func probe(identifiers: [String]) async {
  let supportedLocales = await SpeechTranscriber.supportedLocales
  let installedLocales = await SpeechTranscriber.installedLocales
  var supported: [String: Bool] = [:]
  var installed: [String: Bool] = [:]
  for identifier in identifiers {
    supported[identifier] = supportedLocales.contains {
      localeMatches($0, identifier: identifier)
    }
    installed[identifier] = installedLocales.contains {
      localeMatches($0, identifier: identifier)
    }
  }
  emit([
    "available": true,
    "supported": supported,
    "installed": installed
  ])
}

@available(macOS 26.0, *)
func makeTranscriber(localeIdentifier: String, fast: Bool = true) async -> SpeechTranscriber {
  SpeechTranscriber(
    locale: Locale(identifier: localeIdentifier),
    transcriptionOptions: [],
    reportingOptions: fast ? [.volatileResults, .fastResults] : [],
    attributeOptions: [.audioTimeRange, .transcriptionConfidence]
  )
}

@available(macOS 26.0, *)
func prepare(localeIdentifier: String, keepLocales: [String]?) async {
  let supported = await SpeechTranscriber.supportedLocales
  guard supported.contains(where: { localeMatches($0, identifier: localeIdentifier) }) else {
    fail("locale not supported: \(localeIdentifier)", code: 2)
  }

  // Only this app's reservations are released; active and newly selected locales stay reserved.
  if let keepLocales {
    for locale in await AssetInventory.reservedLocales {
      if !keepLocales.contains(where: { localeMatches(locale, identifier: $0) }) {
        await AssetInventory.release(reservedLocale: locale)
      }
    }
  }
  let transcriber = await makeTranscriber(localeIdentifier: localeIdentifier)
  do {
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await request.downloadAndInstall()
    }
  } catch {
    fail("asset install failed: \(error.localizedDescription)", code: 3)
  }
  await probe(identifiers: [localeIdentifier])
}

@available(macOS 26.0, *)
actor FinalizationController {
  private let analyzers: [SpeechAnalyzer]
  private let secondary: [SpeechAnalyzer]?
  private var finished = false

  init(analyzers: [SpeechAnalyzer], secondary: [SpeechAnalyzer]?) {
    self.analyzers = analyzers
    self.secondary = secondary
  }

  /// S62-5: finalize only the secondary-locale analyzer, then report the covered time.
  /// Apple can deliver the covered results just after finalize returns, so progress is
  /// reported after a short grace; a result arriving later still carries its own watermark.
  func finalizeSecondary(throughMilliseconds: Int) async {
    guard !finished, let secondary else { return }
    let through = CMTime(value: CMTimeValue(max(0, throughMilliseconds) * 16), timescale: 16_000)
    do { for analyzer in secondary { try await analyzer.finalize(through: through) } }
    // Ending the session cancels a pending finalize; that is not a failure of the lane.
    catch is CancellationError { return }
    catch { emit(["type": "error", "message": "secondary finalize failed: \(error.localizedDescription)"]); return }
    try? await Task.sleep(nanoseconds: 50_000_000)
    emit(["type": "progress", "stream": "secondary", "finalizedThroughMs": throughMilliseconds])
  }

  func finalize(throughMilliseconds: Int?) async {
    guard !finished else { return }
    let through = throughMilliseconds.map {
      CMTime(value: CMTimeValue(max(0, $0) * 16), timescale: 16_000)
    }
    for analyzer in analyzers {
      do { try await analyzer.finalize(through: through) }
      catch { emit(["type": "error", "message": "finalize failed: \(error.localizedDescription)"]) }
    }
  }

  func finishThroughEndOfInput() async {
    guard !finished else { return }
    finished = true
    await withTaskGroup(of: Void.self) { group in
      for analyzer in analyzers {
        group.addTask {
          do { try await analyzer.finalizeAndFinishThroughEndOfInput() }
          catch { emit(["type": "error", "message": "finish failed: \(error.localizedDescription)"]) }
        }
      }
    }
  }
}

struct ControlMessage: Decodable {
  let type: String
  let throughMs: Int?
}

@available(macOS 26.0, *)
func startControlReader(fd: Int32, controller: FinalizationController) {
  let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
  Thread.detachNewThread {
    var buffered = Data()
    while true {
      let chunk = handle.availableData
      if chunk.isEmpty { return }
      buffered.append(chunk)
      while let newline = buffered.firstIndex(of: 0x0A) {
        let line = Data(buffered[buffered.startIndex..<newline])
        buffered.removeSubrange(buffered.startIndex...newline)
        guard let message = try? JSONDecoder().decode(ControlMessage.self, from: line) else { continue }
        if message.type == "finalize" {
          Task { await controller.finalize(throughMilliseconds: message.throughMs) }
        } else if message.type == "finalize-secondary", let through = message.throughMs {
          Task { await controller.finalizeSecondary(throughMilliseconds: through) }
        }
      }
    }
  }
}

@available(macOS 26.0, *)
func transcribe(
  localeIdentifier: String,
  secondaryLocaleIdentifier: String?,
  controlFd: Int32?,
  inputFile: String?,
  skipBytes: UInt64,
  realtime: Bool
) async {
  let processStartedNs = DispatchTime.now().uptimeNanoseconds
  let elapsedMs = { Int((DispatchTime.now().uptimeNanoseconds - processStartedNs) / 1_000_000) }
  let supported = await SpeechTranscriber.supportedLocales
  guard supported.contains(where: { localeMatches($0, identifier: localeIdentifier) }) else {
    fail("locale not supported: \(localeIdentifier)", code: 2)
  }
  let installed = await SpeechTranscriber.installedLocales
  guard installed.contains(where: { localeMatches($0, identifier: localeIdentifier) }) else {
    fail("asset not installed: \(localeIdentifier); run prepare before starting", code: 3)
  }

  let fast = await makeTranscriber(localeIdentifier: localeIdentifier)
  let accurate = await makeTranscriber(localeIdentifier: localeIdentifier, fast: false)
  var streams = [("fast", fast), ("accurate", accurate)]
  // S62-5: the other lane's language runs as a third accurate-only analyzer on the same
  // converted buffers. Missing assets degrade to single-locale instead of failing the lane.
  if let secondaryLocaleIdentifier,
     !localeMatches(Locale(identifier: secondaryLocaleIdentifier), identifier: localeIdentifier),
     installed.contains(where: { localeMatches($0, identifier: secondaryLocaleIdentifier) }) {
    streams.append(("secondary", await makeTranscriber(localeIdentifier: secondaryLocaleIdentifier, fast: false)))
    // Volatile results of the secondary are shown as drafts right away (S62-5); the
    // accurate secondary above still decides which language a final keeps.
    streams.append(("secondary-fast", await makeTranscriber(localeIdentifier: secondaryLocaleIdentifier)))
  }
  guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
    compatibleWith: streams.map { $0.1 }
  ) else {
    fail("no compatible analyzer audio format", code: 4)
  }
  guard let inputFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16,
    sampleRate: 16_000,
    channels: 1,
    interleaved: true
  ), let converter = AVAudioConverter(from: inputFormat, to: analyzerFormat) else {
    fail("failed to create audio converter", code: 4)
  }

  // Two independent analyzers are necessary: putting both transcribers into
  // one analyzer makes their reporting settings interfere on macOS 26.4.
  // Audio is converted once and shared, with no audio replay or Whisper worker.
  let analyzers = streams.map { SpeechAnalyzer(modules: [$0.1]) }
  let secondaryAnalyzer = streams.firstIndex { $0.0 == "secondary" }.map { analyzers[$0] }
  let secondaryDraftAnalyzer = streams.firstIndex { $0.0 == "secondary-fast" }.map { analyzers[$0] }
  let controller = FinalizationController(analyzers: analyzers,
    secondary: secondaryAnalyzer.map { [$0] + (secondaryDraftAnalyzer.map { [$0] } ?? []) })
  let inputs = streams.map { _ in AsyncStream<AnalyzerInput>.makeStream() }

  let resultsTasks = streams.map { label, transcriber in Task {
    do {
      for try await result in transcriber.results {
        if (label == "accurate" || label == "secondary") && !result.isFinal { continue }
        let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
        var event: [String: Any] = [
          "type": result.isFinal ? "final" : "partial",
          "stream": label,
          "text": text,
          "startMs": milliseconds(result.range.start),
          "endMs": milliseconds(result.range.end),
          "elapsedMs": elapsedMs()
        ]
        // A later result can finalize unchanged volatile text without reissuing
        // it as isFinal=true. Preserve the module's authoritative progress even
        // for an empty result. Accurate progress also proves when a trailing
        // coarse fast range contains no further canonical words.
        event["finalizedThroughMs"] = milliseconds(result.resultsFinalizationTime)
        if result.isFinal {
          let tokens: [[String: Any]] = result.text.runs.compactMap { run in
            guard let range = run.audioTimeRange else { return nil }
            var token: [String: Any] = ["text": String(result.text[run.range].characters),
              "startMs": milliseconds(range.start), "endMs": milliseconds(range.end)]
            // S62-5: per-word confidence decides which language a dual-locale lane keeps
            // (fast finals: whether a transliterated draft stays visible).
            if let confidence = run.transcriptionConfidence {
              token["confidence"] = (confidence * 1000).rounded() / 1000
            }
            return token
          }
          event["tokens"] = tokens
          if label == "accurate" || label == "secondary" {
            // Result.range includes trailing silence. Use actual speech coverage
            // for the fast-stream barrier, while preserving range for the final.
            event["contentEndMs"] = tokens.compactMap { $0["endMs"] as? Int }.max()
              ?? milliseconds(result.range.end)
          }
        }
        emit(event)
      }
    } catch {
      emit(["type": "error", "message": "\(label) results failed: \(error.localizedDescription)"])
    }
  } }

  do {
    for (index, analyzer) in analyzers.enumerated() {
      try await analyzer.prepareToAnalyze(in: analyzerFormat)
      try await analyzer.start(inputSequence: inputs[index].stream)
    }
  } catch {
    fail("analyzer start failed: \(error.localizedDescription)", code: 5)
  }

  if let controlFd {
    startControlReader(fd: controlFd, controller: controller)
  }
  emit(["type": "ready", "elapsedMs": elapsedMs(), "secondary": secondaryAnalyzer != nil])

  let inputHandle: FileHandle
  if let inputFile {
    do {
      inputHandle = try FileHandle(forReadingFrom: URL(fileURLWithPath: inputFile))
      try inputHandle.seek(toOffset: skipBytes)
    } catch {
      fail("input file failed: \(error.localizedDescription)", code: 7)
    }
  } else {
    inputHandle = FileHandle.standardInput
  }
  let chunkFrames: AVAudioFrameCount = 800 // 50 ms: bounded latency without tiny IPC writes.
  let directFeed = analyzerFormat.commonFormat == .pcmFormatInt16 &&
    analyzerFormat.sampleRate == 16_000 && analyzerFormat.channelCount == 1
  var inputFrames = 0
  var analyzerFrames = 0

  while true {
    let data = inputHandle.readData(ofLength: Int(chunkFrames) * 2)
    if data.isEmpty { break }
    let frames = AVAudioFrameCount(data.count / 2)
    if frames == 0 { continue }
    inputFrames += Int(frames)

    if directFeed {
      guard let buffer = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: frames) else {
        continue
      }
      buffer.frameLength = frames
      data.withUnsafeBytes { bytes in
        if let source = bytes.baseAddress, let destination = buffer.int16ChannelData?[0] {
          memcpy(destination, source, Int(frames) * MemoryLayout<Int16>.size)
        }
      }
      analyzerFrames += Int(frames)
      for input in inputs { input.continuation.yield(AnalyzerInput(buffer: buffer)) }
      if realtime { try? await Task.sleep(nanoseconds: 50_000_000) }
      continue
    }

    guard let inputBuffer = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: frames) else {
      continue
    }
    inputBuffer.frameLength = frames
    data.withUnsafeBytes { bytes in
      if let source = bytes.baseAddress, let destination = inputBuffer.int16ChannelData?[0] {
        memcpy(destination, source, Int(frames) * MemoryLayout<Int16>.size)
      }
    }

    let ratio = analyzerFormat.sampleRate / inputFormat.sampleRate
    let capacity = AVAudioFrameCount((Double(frames) * ratio).rounded(.up) + 32)
    guard let outputBuffer = AVAudioPCMBuffer(
      pcmFormat: analyzerFormat,
      frameCapacity: capacity
    ) else { continue }
    var suppliedInput = false
    var conversionError: NSError?
    converter.convert(to: outputBuffer, error: &conversionError) { _, status in
      if suppliedInput {
        status.pointee = .noDataNow
        return nil
      }
      suppliedInput = true
      status.pointee = .haveData
      return inputBuffer
    }
    if let conversionError {
      emit(["type": "error", "message": "audio conversion failed: \(conversionError.localizedDescription)"])
      continue
    }
    if outputBuffer.frameLength > 0 {
      analyzerFrames += Int(outputBuffer.frameLength)
      for input in inputs { input.continuation.yield(AnalyzerInput(buffer: outputBuffer)) }
    }
    if realtime { try? await Task.sleep(nanoseconds: 50_000_000) }
  }

  if inputFile != nil { try? inputHandle.close() }

  // EOF is the only synthetic end condition. We never generate wall-clock silence:
  // a real audio tap already supplies real silence, while injected/paused streams
  // must not move the analyzer timeline behind the caller's back.
  for input in inputs { input.continuation.finish() }
  await controller.finishThroughEndOfInput()
  for task in resultsTasks { await task.value }
  emit([
    "type": "metrics",
    "inputFrames": inputFrames,
    "analyzerFrames": analyzerFrames,
    "analyzerCount": analyzers.count,
    "elapsedMs": elapsedMs()
  ])
  emit(["type": "complete"])
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let command = arguments.first else {
  FileHandle.standardError.write(
    "usage: stt-apple probe <bcp47...> | prepare --locale <bcp47> | run --locale <bcp47> [--secondary-locale <bcp47>] [--control-fd N]\n"
      .data(using: .utf8)!
  )
  exit(64)
}

// Referencing both strings keeps packaged-binary lineage and behavior probes stable.
_ = compiledSttAppleSourceSha256
_ = sttAppleBehaviorMarker

let semaphore = DispatchSemaphore(value: 0)
Task {
  if #available(macOS 26.0, *) {
    var keepLocales: [String]?
    var localeIdentifier: String?
    var secondaryLocaleIdentifier: String?
    var controlFd: Int32?
    var inputFile: String?
    var skipBytes: UInt64 = 0
    var realtime = false
    var index = 1
    while index < arguments.count {
      switch arguments[index] {
      case "--locale":
        index += 1
        if index < arguments.count { localeIdentifier = arguments[index] }
      case "--secondary-locale":
        index += 1
        if index < arguments.count { secondaryLocaleIdentifier = arguments[index] }
      case "--keep-locales":
        index += 1
        if index < arguments.count { keepLocales = arguments[index].split(separator: ",").map(String.init) }
      case "--control-fd":
        index += 1
        if index < arguments.count { controlFd = Int32(arguments[index]) }
      case "--input-file":
        index += 1
        if index < arguments.count { inputFile = arguments[index] }
      case "--skip-bytes":
        index += 1
        if index < arguments.count { skipBytes = UInt64(arguments[index]) ?? 0 }
      case "--realtime":
        realtime = true
      default:
        break
      }
      index += 1
    }

    switch command {
    case "probe":
      await probe(identifiers: Array(arguments.dropFirst()))
    case "prepare":
      guard let localeIdentifier else { fail("missing --locale", code: 64) }
      await prepare(localeIdentifier: localeIdentifier, keepLocales: keepLocales)
    case "run":
      guard let localeIdentifier else { fail("missing --locale", code: 64) }
      await transcribe(
        localeIdentifier: localeIdentifier,
        secondaryLocaleIdentifier: secondaryLocaleIdentifier,
        controlFd: controlFd,
        inputFile: inputFile,
        skipBytes: skipBytes,
        realtime: realtime
      )
    default:
      fail("unknown command: \(command)", code: 64)
    }
  } else if command == "probe" {
    emit(["available": false, "supported": [String: Bool](), "installed": [String: Bool]()])
  } else {
    fail("SpeechAnalyzer requires macOS 26 or later", code: 2)
  }
  semaphore.signal()
}
semaphore.wait()
