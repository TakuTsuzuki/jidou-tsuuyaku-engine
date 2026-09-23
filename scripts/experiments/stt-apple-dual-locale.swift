// Experiment only (not shipped): how SpeechTranscriber behaves when the audio is in a
// different language than its locale, and what running a second locale costs.
//
//   stt-apple-dual-locale --input-file x.pcm --locales en-US,ja-JP --mode separate|shared
//                         [--detector] [--fast] [--redact] [--realtime]
//
// separate = one SpeechAnalyzer per module (the product's current shape)
// shared   = one SpeechAnalyzer holding every module
// --redact prints only lengths/script classes/confidence (owner corpus: no content leaves memory)

@preconcurrency import AVFoundation
import CoreMedia
import Foundation
import Speech

let outputLock = NSLock()
func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
        let line = String(data: data, encoding: .utf8) else { return }
  outputLock.lock(); print(line); fflush(stdout); outputLock.unlock()
}
func ms(_ t: CMTime) -> Int { t.isNumeric ? max(0, Int((CMTimeGetSeconds(t) * 1000).rounded())) : 0 }

func scriptClass(_ s: String) -> [String: Int] {
  var kana = 0, han = 0, latin = 0
  for u in s.unicodeScalars {
    switch u.value {
    case 0x3040...0x30FF: kana += 1
    case 0x4E00...0x9FFF: han += 1
    case 0x41...0x5A, 0x61...0x7A: latin += 1
    default: break
    }
  }
  return ["kana": kana, "han": han, "latin": latin]
}

func cpuMs() -> Int {
  var usage = rusage(); getrusage(RUSAGE_SELF, &usage)
  let u = Int(usage.ru_utime.tv_sec) * 1000 + Int(usage.ru_utime.tv_usec) / 1000
  let s = Int(usage.ru_stime.tv_sec) * 1000 + Int(usage.ru_stime.tv_usec) / 1000
  return u + s
}

@available(macOS 26.0, *)
func run(inputFile: String, locales: [String], fastLocales: [String], shared: Bool, detector: Bool, fast: Bool,
         redact: Bool, realtime: Bool) async throws {
  let started = DispatchTime.now().uptimeNanoseconds
  var modules: [(String, String, any SpeechModule)] = []
  for locale in locales {
    modules.append(("accurate", locale, SpeechTranscriber(locale: Locale(identifier: locale),
      transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])))
    if fast || fastLocales.contains(locale) {
      modules.append(("fast", locale, SpeechTranscriber(locale: Locale(identifier: locale),
        transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults],
        attributeOptions: [.audioTimeRange, .transcriptionConfidence])))
    }
  }
  if detector {
    modules.append(("detector", "-", SpeechDetector(detectionOptions: .init(sensitivityLevel: .medium), reportResults: true)))
  }
  let all = modules.map { $0.2 }
  guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: all) else {
    throw NSError(domain: "fmt", code: 1)
  }
  // SpeechDetector cannot run alone; in separate mode it rides with the first transcriber.
  var groups: [[any SpeechModule]] = shared ? [all] : all.filter { !($0 is SpeechDetector) }.map { [$0] }
  if !shared, let d = all.first(where: { $0 is SpeechDetector }) { groups[0].append(d) }
  let analyzers = groups.map { SpeechAnalyzer(modules: $0) }
  let inputs = groups.map { _ in AsyncStream<AnalyzerInput>.makeStream() }

  let forceSecondary = args.contains("--force-secondary")
  let secondaryLocale = locales.count > 1 ? locales[1] : ""
  let secondaryAnalyzers: [SpeechAnalyzer] = shared ? [] : zip(groups, analyzers).compactMap { group, analyzer in
    modules.contains { $0.1 == secondaryLocale && $0.0 == "accurate" && $0.2 === group[0] } ? analyzer : nil
  }
  let t0 = DispatchTime.now().uptimeNanoseconds
  let wallMs = { Int((DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000) }
  var tasks: [Task<Void, Never>] = []
  for (stream, locale, module) in modules {
    if let t = module as? SpeechTranscriber {
      tasks.append(Task {
        do {
          for try await r in t.results {
            if stream == "accurate" && !r.isFinal { continue }
            let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            var confs: [Double] = []
            for run in r.text.runs { if let c = run.transcriptionConfidence { confs.append(c) } }
            var e: [String: Any] = ["type": r.isFinal ? "final" : "partial", "stream": stream, "locale": locale,
              "startMs": ms(r.range.start), "endMs": ms(r.range.end),
              "finalizedThroughMs": ms(r.resultsFinalizationTime), "chars": text.count,
              "script": scriptClass(text), "runs": confs.count]
            if !confs.isEmpty {
              e["confMin"] = confs.min()!; e["confMean"] = confs.reduce(0, +) / Double(confs.count)
            }
            if !redact {
              e["text"] = text
              e["tokens"] = r.text.runs.map { run -> [String: Any] in
                var t: [String: Any] = ["t": String(r.text[run.range].characters)]
                if let tr = run.audioTimeRange { t["s"] = ms(tr.start); t["e"] = ms(tr.end) }
                if let c = run.transcriptionConfidence { t["c"] = (c * 100).rounded() / 100 }
                return t
              }
            }
            e["wallMs"] = wallMs()
            if stream == "accurate" || r.isFinal || args.contains("--volatile") { emit(e) }
            if forceSecondary && stream == "accurate" && locale == locales[0] && r.isFinal {
              // Cut the secondary at the primary's last word end: a real pause. The result
              // range end can reach into the next speech and a mid-speech cut drops words.
              let lastWordEnd = r.text.runs.compactMap { $0.audioTimeRange?.end }.max()
              let through = lastWordEnd ?? r.range.end
              for a in secondaryAnalyzers { Task {
                try? await a.finalize(through: through)
                emit(["type": "finalizeReturned", "throughMs": ms(through), "wallMs": wallMs()])
              } }
            }
          }
        } catch { emit(["type": "error", "stream": stream, "locale": locale, "message": "\(error)"]) }
      })
    } else if let d = module as? SpeechDetector {
      tasks.append(Task {
        do {
          for try await r in d.results {
            emit(["type": "detector", "startMs": ms(r.range.start), "endMs": ms(r.range.end),
                  "speech": r.speechDetected, "final": r.isFinal])
          }
        } catch { emit(["type": "error", "stream": "detector", "message": "\(error)"]) }
      })
    }
  }
  for (i, a) in analyzers.enumerated() {
    try await a.prepareToAnalyze(in: format)
    try await a.start(inputSequence: inputs[i].stream)
  }
  let readyMs = Int((DispatchTime.now().uptimeNanoseconds - started) / 1_000_000)
  let cpuAtReady = cpuMs()

  let inFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
  let converter = AVAudioConverter(from: inFmt, to: format)!
  let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: inputFile))
  var frames = 0
  while true {
    let data = handle.readData(ofLength: 800 * 2)
    if data.isEmpty { break }
    let n = AVAudioFrameCount(data.count / 2)
    frames += Int(n)
    let inBuf = AVAudioPCMBuffer(pcmFormat: inFmt, frameCapacity: n)!
    inBuf.frameLength = n
    data.withUnsafeBytes { memcpy(inBuf.int16ChannelData![0], $0.baseAddress!, Int(n) * 2) }
    let out = AVAudioPCMBuffer(pcmFormat: format,
      frameCapacity: AVAudioFrameCount(Double(n) * format.sampleRate / 16_000 + 32))!
    var supplied = false
    var err: NSError?
    converter.convert(to: out, error: &err) { _, status in
      if supplied { status.pointee = .noDataNow; return nil }
      supplied = true; status.pointee = .haveData; return inBuf
    }
    for input in inputs { input.continuation.yield(AnalyzerInput(buffer: out)) }
    if realtime { try? await Task.sleep(nanoseconds: 50_000_000) }
  }
  for input in inputs { input.continuation.finish() }
  await withTaskGroup(of: Void.self) { g in
    for a in analyzers { g.addTask { try? await a.finalizeAndFinishThroughEndOfInput() } }
  }
  for t in tasks { await t.value }
  emit(["type": "metrics", "mode": shared ? "shared" : "separate", "modules": modules.count,
        "analyzers": analyzers.count, "audioMs": frames / 16, "readyMs": readyMs,
        "cpuMsAfterReady": cpuMs() - cpuAtReady, "cpuMsTotal": cpuMs(),
        "elapsedMs": Int((DispatchTime.now().uptimeNanoseconds - started) / 1_000_000)])
}

var args = Array(CommandLine.arguments.dropFirst())
func value(_ flag: String) -> String? {
  guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
  return args[i + 1]
}
let sem = DispatchSemaphore(value: 0)
Task {
  if #available(macOS 26.0, *) {
    do {
      try await run(inputFile: value("--input-file")!, locales: (value("--locales") ?? "en-US,ja-JP")
        .split(separator: ",").map(String.init),
        fastLocales: (value("--fast-locales") ?? "").split(separator: ",").map(String.init), shared: value("--mode") == "shared",
        detector: args.contains("--detector"), fast: args.contains("--fast"),
        redact: args.contains("--redact"), realtime: args.contains("--realtime"))
    } catch { emit(["type": "error", "message": "\(error)"]) }
  }
  sem.signal()
}
sem.wait()
