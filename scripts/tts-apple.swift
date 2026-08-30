// S27-9: Apple AVSpeechSynthesizer TTSヘルパー(macOS 26+)
//
// プロトコル:
//   tts-apple probe ja-JP en-US zh-CN
//     → {"available":true,"voices":{"ja-JP":{"id":"...","name":"Kyoko (Enhanced)","quality":"enhanced"},...}}
//       各ロケールで導入済み最高品質(premium>enhanced>default)の声を1つ返す。未導入はnull
//   tts-apple serve
//     stdin  : NDJSON {"id":1,"voice":"<identifier>","text":"...","rate":0.5}
//              {"id":1,"cancel":true} で当該合成を中断(stopSpeaking)
//     stdout : NDJSON {"id":1,"path":"/tmp/....wav"} / {"id":1,"error":"..."}
//              WAVは24kHz PCM16 mono(SayTts/Kokoroと同一契約)。呼び出し側が読後に削除する
//
// 注意: AVSpeechSynthesizer.writeはmainキュー配送のため、dispatchMainでmainキューを回す
// (translate-appleと同じ制約)。

import AVFoundation
import Foundation

// build-native-tts-apple.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledTtsAppleSourceSha256 = "__TTS_APPLE_SOURCE_SHA256__"
private let ttsAppleBehaviorMarker = "jido.native.tts-apple.lineage.v1"

func emitLine(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func qualityLabel(_ quality: AVSpeechSynthesisVoiceQuality) -> String {
  switch quality {
  case .premium: return "premium"
  case .enhanced: return "enhanced"
  default: return "default"
  }
}

func qualityRank(_ quality: AVSpeechSynthesisVoiceQuality) -> Int {
  switch quality {
  case .premium: return 2
  case .enhanced: return 1
  default: return 0
  }
}

/** ロケールごとの導入済み最高品質の声 */
func bestVoice(for localeId: String) -> AVSpeechSynthesisVoice? {
  AVSpeechSynthesisVoice.speechVoices()
    .filter { $0.language.lowercased() == localeId.lowercased() }
    .max { qualityRank($0.quality) < qualityRank($1.quality) }
}

func runProbe(localeIds: [String]) {
  var voices: [String: Any] = [:]
  for localeId in localeIds {
    if let voice = bestVoice(for: localeId) {
      voices[localeId] = [
        "id": voice.identifier,
        "name": voice.name,
        "quality": qualityLabel(voice.quality)
      ]
    } else {
      voices[localeId] = NSNull()
    }
  }
  emitLine(["available": true, "voices": voices])
}

/** 合成1件: write(_:toBufferCallback:)で受けたバッファを24kHz PCM16 mono WAVへ変換して保存 */
final class SynthesisJob {
  private let synthesizer = AVSpeechSynthesizer()
  private var buffers: [AVAudioPCMBuffer] = []

  func run(text: String, voiceId: String, rate: Float?) async throws -> String {
    let utterance = AVSpeechUtterance(string: text)
    guard let voice = AVSpeechSynthesisVoice(identifier: voiceId) else {
      throw NSError(domain: "tts-apple", code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "voice not found: \(voiceId)"])
    }
    utterance.voice = voice
    if let rate { utterance.rate = rate }

    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      var finished = false
      self.synthesizer.write(utterance) { [weak self] buffer in
        guard let self else { return }
        guard let pcm = buffer as? AVAudioPCMBuffer else { return }
        if pcm.frameLength == 0 {
          // 空バッファ=合成完了
          if !finished {
            finished = true
            continuation.resume()
          }
          return
        }
        self.buffers.append(pcm)
      }
    }

    guard let first = self.buffers.first else {
      throw NSError(domain: "tts-apple", code: 3,
                    userInfo: [NSLocalizedDescriptionKey: "no audio produced"])
    }

    // 出力契約: 24kHz PCM16 mono WAV(SayTts/Kokoroと同一)
    guard let outFormat = AVAudioFormat(
      commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true
    ), let converter = AVAudioConverter(from: first.format, to: outFormat) else {
      throw NSError(domain: "tts-apple", code: 4,
                    userInfo: [NSLocalizedDescriptionKey: "converter setup failed"])
    }

    var pcmData = Data()
    for buffer in self.buffers {
      let ratio = outFormat.sampleRate / buffer.format.sampleRate
      let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up) + 64)
      guard let out = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { continue }
      var fed = false
      var conversionError: NSError?
      converter.convert(to: out, error: &conversionError) { _, status in
        if fed {
          status.pointee = .noDataNow
          return nil
        }
        fed = true
        status.pointee = .haveData
        return buffer
      }
      if conversionError == nil, out.frameLength > 0, let channel = out.int16ChannelData?[0] {
        pcmData.append(Data(bytes: channel, count: Int(out.frameLength) * 2))
      }
    }

    let path = NSTemporaryDirectory() + "jido-tts-apple-\(UUID().uuidString).wav"
    try wavData(pcm: pcmData, sampleRate: 24_000).write(to: URL(fileURLWithPath: path))
    return path
  }

  func cancel() {
    synthesizer.stopSpeaking(at: .immediate)
  }
}

func wavData(pcm: Data, sampleRate: UInt32) -> Data {
  var data = Data()
  let byteRate = sampleRate * 2
  data.append("RIFF".data(using: .ascii)!)
  data.append(withUnsafeBytes(of: UInt32(36 + pcm.count).littleEndian) { Data($0) })
  data.append("WAVE".data(using: .ascii)!)
  data.append("fmt ".data(using: .ascii)!)
  data.append(withUnsafeBytes(of: UInt32(16).littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: UInt16(1).littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: UInt16(1).littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: sampleRate.littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: byteRate.littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: UInt16(2).littleEndian) { Data($0) })
  data.append(withUnsafeBytes(of: UInt16(16).littleEndian) { Data($0) })
  data.append("data".data(using: .ascii)!)
  data.append(withUnsafeBytes(of: UInt32(pcm.count).littleEndian) { Data($0) })
  data.append(pcm)
  return data
}

func runServe() {
  emitLine(["type": "ready"])
  var jobs: [Int: SynthesisJob] = [:]
  let jobsLock = NSLock()

  // stdinはブロッキング読みの専用スレッド、合成要求はTaskで並行実行
  Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
      guard !line.isEmpty,
            let data = line.data(using: .utf8),
            let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let id = request["id"] as? Int else { continue }
      if request["cancel"] as? Bool == true {
        jobsLock.lock()
        let job = jobs[id]
        jobsLock.unlock()
        job?.cancel()
        continue
      }
      guard let text = request["text"] as? String,
            let voiceId = request["voice"] as? String else {
        emitLine(["id": id, "error": "missing text/voice"])
        continue
      }
      let rate = (request["rate"] as? NSNumber)?.floatValue
      let job = SynthesisJob()
      jobsLock.lock()
      jobs[id] = job
      jobsLock.unlock()
      Task {
        do {
          let path = try await job.run(text: text, voiceId: voiceId, rate: rate)
          emitLine(["id": id, "path": path])
        } catch {
          emitLine(["id": id, "error": error.localizedDescription])
        }
        jobsLock.lock()
        jobs[id] = nil
        jobsLock.unlock()
      }
    }
    // stdin EOF: 処理中ジョブのドレインを待ってから終了する
    while true {
      jobsLock.lock()
      let remaining = jobs.count
      jobsLock.unlock()
      if remaining == 0 { break }
      Thread.sleep(forTimeInterval: 0.1)
    }
    exit(0)
  }
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let mode = arguments.first else {
  FileHandle.standardError.write("usage: tts-apple probe <bcp47...> | serve\n".data(using: .utf8)!)
  exit(64)
}

switch mode {
case "source-sha256":
  print("\(compiledTtsAppleSourceSha256) \(ttsAppleBehaviorMarker)")
  exit(0)
case "probe":
  runProbe(localeIds: Array(arguments.dropFirst()))
  exit(0)
case "serve":
  runServe()
  // AVSpeechSynthesizer.writeのコールバックはmainキュー配送(translate-appleと同じ制約)
  dispatchMain()
default:
  FileHandle.standardError.write("unknown mode: \(mode)\n".data(using: .utf8)!)
  exit(64)
}
