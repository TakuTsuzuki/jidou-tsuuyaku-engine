// 指定出力デバイスへ音声を再生するヘルパー(既定出力は変更しない=CORE-3)。
//
// 2モード:
// 1) ファイルモード(従来): WAVを一括再生。E2E(V9/V8のループバック注入)用。
//    usage: audio-play "<device name substring>" <wav path> [gain(0..1)]
// 2) ストリームモード(S33-4b): stdinのPCM16LE monoを指定デバイスへ連続再生する。
//    mainプロセス所有のAI音声再生(逐次TTS/realtime/live)の実体。
//    旧renderer AudioWorklet(pcm-stream-player)のリング意味論
//    (プリロール/再プリロール/アンダーラン計数/デクリック/再生位置)を移植した。
//    usage: audio-play --stream "<device>" <inputRate> <prerollMs> <rePrerollMs>
//                       <rebufferAfterMs> <declickMs> <activityHangoverMs>
//    stdin EOF=graceful(残量を再生しきって {"event":"drained"} を出して終了)、
//    SIGTERM=abort(即終了)。stderrへ1行JSONで status/position/drained を報告する。
//
// 前提(CORE-0b): 旧workletのS8-14(v3)適応再プリロール(escalate)は、現行config
// (SPEAK_REPREROLL_MAX_MS == SPEAK_REALTIME_REPREROLL_MS = 300ms)では数学的に不活性
// (min(max, max(base, cur*2)) == base)のため移植しない。上限値を分けたくなったら
// escalate窓ごと移植すること(micRouting.tsの定数コメントにも同じ注意を記載)。
// build: swiftc -O scripts/audio-play.swift -o vendor/bin/audio-play
import AVFoundation
import CoreAudio
import Darwin
import Foundation

func addr(_ sel: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func deviceByName(_ contains: String) -> AudioDeviceID? {
    var a = addr(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size) == noErr else { return nil }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size, &ids) == noErr else { return nil }
    for id in ids {
        var na = addr(kAudioObjectPropertyName)
        var cf: CFString? = nil
        var s = UInt32(MemoryLayout<CFString?>.size)
        let st = withUnsafeMutablePointer(to: &cf) { AudioObjectGetPropertyData(id, &na, 0, nil, &s, $0) }
        if st == noErr, let n = cf as String?, n.localizedCaseInsensitiveContains(contains) { return id }
    }
    return nil
}

func emitLine(_ object: [String: Any]) {
    var data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"ok\":false,\"error\":\"JSON encoding failed\"}".utf8)
    data.append(0x0a)
    FileHandle.standardError.write(data)
}

func fail(_ message: String) -> Never {
    emitLine(["ok": false, "error": message])
    exit(1)
}

// ---------------------------------------------------------------------------
// ストリームモード(S33-4b)
// ---------------------------------------------------------------------------

/**
 * 旧pcm-stream-player worklet(renderer)のリング意味論の移植。
 * - プリロール: currentPreroll未満の残量では出力しない(初回=preroll、フレーズ間=rePreroll)
 * - アンダーラン: フレーズ再生中の短い欠落は計数のみ。rebufferAfter以上続いたら
 *   フレーズ終端とみなし再プリロール待機へ(rebuffers計数)
 * - デクリック: ギャップ復帰の先頭ランプアップ/枯渇開始の末尾ランプダウン(S8-17)
 * - 再生位置: 実際に出力した非パディングフレーム数(入力レート基準。S15-1)
 * - アクティビティ: 実出力→ON、hangover超の無出力→OFF(S15-3。表示・統計用)
 */
final class StreamPlayerState {
    private let lock = NSLock()
    private var ring: [Float]
    private let capacity: Int
    private var readIndex = 0
    private var writeIndex = 0
    private var size = 0
    private var started: Bool
    private var currentPreroll: Int
    private let preroll: Int
    private let rePreroll: Int
    private let rebufferAfter: Int
    private let declickRamp: Int
    private let activityHangover: Int
    private var emptyRun = 0
    private var pendingFadeIn = false
    private var inactiveRun = 0

    // 観測値(position報告)
    private(set) var playedFrames = 0
    private(set) var underruns = 0
    private(set) var rebuffers = 0
    private(set) var playing = false
    private var ending = false
    private(set) var drained = false

    init(capacity: Int, preroll: Int, rePreroll: Int, rebufferAfter: Int, declickRamp: Int, activityHangover: Int) {
        self.capacity = max(1, capacity)
        self.ring = [Float](repeating: 0, count: self.capacity)
        self.preroll = max(0, preroll)
        self.rePreroll = max(0, rePreroll)
        self.rebufferAfter = max(1, rebufferAfter)
        self.declickRamp = max(0, declickRamp)
        self.activityHangover = max(1, activityHangover)
        self.started = preroll == 0
        self.currentPreroll = preroll
    }

    func push(_ samples: [Float]) {
        lock.lock()
        defer { lock.unlock() }
        if ending { return }
        for offset in max(0, samples.count - capacity)..<samples.count {
            if size == capacity {
                readIndex = (readIndex + 1) % capacity
                size -= 1
            }
            ring[writeIndex] = samples[offset]
            writeIndex = (writeIndex + 1) % capacity
            size += 1
        }
    }

    /** stdin EOF: 残量を再生しきって終わる(プリロール未満の短い最終フレーズも捨てない) */
    func end() {
        lock.lock()
        defer { lock.unlock() }
        ending = true
        if size > 0 { started = true }
        if size == 0 { drained = true }
    }

    func snapshot() -> (playedFrames: Int, playing: Bool, underruns: Int, rebuffers: Int, drained: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (playedFrames, playing, underruns, rebuffers, drained)
    }

    /** レンダーコールバック: frameCountぶんを埋める(不足は無音パディング) */
    func pull(into buffer: UnsafeMutablePointer<Float>, frameCount: Int) {
        lock.lock()
        defer { lock.unlock() }
        for i in 0..<frameCount { buffer[i] = 0 }
        if !started {
            if size < currentPreroll { return }
            started = true
            emptyRun = 0
        }
        let emptyRunAtEntry = emptyRun
        let readable = min(frameCount, size)
        for i in 0..<readable {
            buffer[i] = ring[readIndex]
            readIndex = (readIndex + 1) % capacity
        }
        size -= readable
        playedFrames += readable
        if declickRamp > 0, readable > 0 {
            if emptyRunAtEntry > 0 || pendingFadeIn {
                let rampIn = min(readable, declickRamp)
                for k in 0..<rampIn { buffer[k] *= Float(k + 1) / Float(rampIn) }
            }
            pendingFadeIn = false
            if readable < frameCount {
                let rampOut = min(readable, declickRamp)
                for k in 0..<rampOut {
                    buffer[readable - rampOut + k] *= Float(rampOut - 1 - k) / Float(rampOut)
                }
            }
        }
        if !ending {
            if readable > 0, emptyRun > 0 {
                underruns += 1
                emptyRun = 0
            }
            if readable < frameCount {
                emptyRun += frameCount - readable
                if emptyRun >= rebufferAfter {
                    started = false
                    currentPreroll = rePreroll
                    rebuffers += 1
                    emptyRun = 0
                    pendingFadeIn = true
                }
            }
        }
        // アクティビティ(S15-3): 実出力→ON、hangover超の無出力→OFF
        if readable > 0 {
            inactiveRun = 0
            playing = true
        } else if playing {
            inactiveRun += frameCount
            if inactiveRun >= activityHangover { playing = false }
        }
        if ending, size == 0 { drained = true }
    }
}

func runStreamMode(_ args: [String]) -> Never {
    // audio-play --stream <device> <inputRate> <prerollMs> <rePrerollMs> <rebufferAfterMs> <declickMs> <activityHangoverMs>
    guard args.count >= 4, let inputRate = Int(args[3]), inputRate > 0 else {
        fail("usage: audio-play --stream <device substring> <inputRate> [prerollMs] [rePrerollMs] [rebufferAfterMs] [declickMs] [activityHangoverMs]")
    }
    let msArg = { (index: Int, fallback: Int) -> Int in
        args.count > index ? (Int(args[index]) ?? fallback) : fallback
    }
    let toFrames = { (ms: Int) -> Int in max(0, ms * inputRate / 1000) }
    let prerollMs = msArg(4, 300)
    let rePrerollMs = msArg(5, prerollMs)
    let rebufferAfterMs = msArg(6, 250)
    let declickMs = msArg(7, 3)
    let activityHangoverMs = msArg(8, 150)

    guard let dev = deviceByName(args[2]) else { fail("device not found: \(args[2])") }

    let state = StreamPlayerState(
        capacity: inputRate * 30,
        preroll: toFrames(prerollMs),
        rePreroll: toFrames(rePrerollMs),
        rebufferAfter: toFrames(rebufferAfterMs),
        declickRamp: toFrames(declickMs),
        activityHangover: toFrames(activityHangoverMs)
    )

    let engine = AVAudioEngine()
    var devId = dev
    guard let outUnit = engine.outputNode.audioUnit,
          AudioUnitSetProperty(outUnit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &devId, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr
    else { fail("failed to bind output device") }

    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(inputRate), channels: 1, interleaved: false) else {
        fail("invalid input format")
    }
    let source = AVAudioSourceNode(format: format) { _, _, frameCount, audioBufferList -> OSStatus in
        let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
        guard let data = buffers[0].mData else { return noErr }
        state.pull(into: data.assumingMemoryBound(to: Float.self), frameCount: Int(frameCount))
        return noErr
    }
    engine.attach(source)
    engine.connect(source, to: engine.mainMixerNode, format: format)
    do {
        try engine.start()
    } catch {
        fail("engine start failed: \(error.localizedDescription)")
    }
    emitLine(["ok": true, "device": args[2], "inputRate": inputRate])

    // SIGTERM = abort(即終了。graceful drainはstdin EOFで表現する)
    signal(SIGTERM) { _ in exit(0) }
    signal(SIGPIPE, SIG_IGN)

    // stdin読み取り(ブロッキング)。PCM16LE mono → Float32
    DispatchQueue.global(qos: .userInteractive).async {
        let readChunk = 9_600 // 200ms @24k
        var raw = Data(capacity: readChunk)
        var carry: UInt8? = nil
        while true {
            var buf = [UInt8](repeating: 0, count: readChunk)
            let n = read(STDIN_FILENO, &buf, readChunk)
            if n <= 0 {
                if n < 0 && (errno == EINTR || errno == EAGAIN) { continue }
                state.end()
                return
            }
            raw.removeAll(keepingCapacity: true)
            if let c = carry {
                raw.append(c)
                carry = nil
            }
            raw.append(contentsOf: buf[0..<n])
            let completeBytes = raw.count - (raw.count % 2)
            if completeBytes < raw.count { carry = raw[raw.count - 1] }
            var samples = [Float]()
            samples.reserveCapacity(completeBytes / 2)
            raw.withUnsafeBytes { (ptr: UnsafeRawBufferPointer) in
                var offset = 0
                while offset + 1 < completeBytes {
                    let lo = UInt16(ptr[offset])
                    let hi = UInt16(ptr[offset + 1])
                    let value = Int16(bitPattern: (hi << 8) | lo)
                    samples.append(Float(value) / 32_768.0)
                    offset += 2
                }
            }
            state.push(samples)
        }
    }

    // 250ms周期のposition報告+drained検知(mainの再生位置イベント=S15-2/S18-1の駆動源)
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
    timer.schedule(deadline: .now() + .milliseconds(250), repeating: .milliseconds(250))
    timer.setEventHandler {
        let s = state.snapshot()
        emitLine([
            "event": "position",
            "playedFrames": s.playedFrames,
            "playing": s.playing,
            "underruns": s.underruns,
            "rebuffers": s.rebuffers,
        ])
        if s.drained {
            emitLine(["event": "drained", "playedFrames": s.playedFrames])
            engine.stop()
            exit(0)
        }
    }
    timer.resume()
    dispatchMain()
}

// ---------------------------------------------------------------------------
// エントリポイント
// ---------------------------------------------------------------------------

let args = CommandLine.arguments
if args.count >= 2, args[1] == "--stream" {
    runStreamMode(args)
}

// ファイルモード(従来。E2Eのループバック注入用)
guard args.count >= 3 else { fail("usage: audio-play <device substring> <wav path> [gain]") }
let gain = args.count > 3 ? (Float(args[3]) ?? 1.0) : 1.0
guard let dev = deviceByName(args[1]) else { fail("device not found: \(args[1])") }

let engine = AVAudioEngine()
var devId = dev
guard let outUnit = engine.outputNode.audioUnit,
      AudioUnitSetProperty(outUnit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &devId, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr
else { fail("failed to bind output device") }

do {
    let file = try AVAudioFile(forReading: URL(fileURLWithPath: args[2]))
    let player = AVAudioPlayerNode()
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: file.processingFormat)
    engine.mainMixerNode.outputVolume = gain
    try engine.start()
    player.scheduleFile(file, at: nil)
    player.play()
    let seconds = Double(file.length) / file.processingFormat.sampleRate
    FileHandle.standardError.write("{\"ok\":true,\"device\":\"\(args[1])\",\"seconds\":\(seconds),\"gain\":\(gain)}\n".data(using: .utf8)!)
    Thread.sleep(forTimeInterval: seconds + 0.5)
    engine.stop()
} catch {
    fail("playback failed: \(error.localizedDescription)")
}
