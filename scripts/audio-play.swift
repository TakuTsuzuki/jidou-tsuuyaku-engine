// 指定出力デバイスへ音声を再生するヘルパー(既定出力は変更しない=CORE-3)。
//
// 2モード:
// 1) ファイルモード(従来): WAVを一括再生。E2E(V9/V8のループバック注入)用。
//    usage: audio-play "<device name substring>" <wav path> [gain(0..1)] [--device-uid <uid>]
// 2) ストリームモード(S33-4b): stdinのPCM16LE monoを指定デバイスへ連続再生する。
//    mainプロセス所有のAI音声再生(逐次TTS/realtime/live)の実体。
//    旧renderer AudioWorklet(pcm-stream-player)のリング意味論
//    (プリロール/再プリロール/アンダーラン計数/デクリック/再生位置)を移植した。
//    usage: audio-play --stream "<device>" <inputRate> <prerollMs> <rePrerollMs>
//                       <rebufferAfterMs> <declickMs> <activityHangoverMs> [--device-uid <uid>]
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

private struct DeviceResolutionError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

private struct ResolvedAudioDevice {
    let id: AudioDeviceID
    let name: String
    let uid: String
}

private func devicePropertyAddress(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
}

private func deviceStringProperty(
    _ device: AudioDeviceID,
    _ selector: AudioObjectPropertySelector
) -> String? {
    var property = devicePropertyAddress(selector)
    var value: CFString?
    var size = UInt32(MemoryLayout<CFString?>.size)
    let status = withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(device, &property, 0, nil, &size, $0)
    }
    return status == noErr ? value as String? : nil
}

private func audioDeviceIDs() throws -> [AudioDeviceID] {
    var property = devicePropertyAddress(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    let system = AudioObjectID(kAudioObjectSystemObject)
    guard AudioObjectGetPropertyDataSize(system, &property, 0, nil, &size) == noErr else {
        throw DeviceResolutionError("could not list audio devices")
    }
    var devices = [AudioDeviceID](
        repeating: 0,
        count: Int(size) / MemoryLayout<AudioDeviceID>.size
    )
    guard AudioObjectGetPropertyData(system, &property, 0, nil, &size, &devices) == noErr else {
        throw DeviceResolutionError("could not read audio devices")
    }
    return devices
}

private func deviceByUID(_ requestedUID: String) throws -> ResolvedAudioDevice {
    for device in try audioDeviceIDs() {
        guard deviceStringProperty(device, kAudioDevicePropertyDeviceUID) == requestedUID else { continue }
        return ResolvedAudioDevice(
            id: device,
            name: deviceStringProperty(device, kAudioObjectPropertyName) ?? requestedUID,
            uid: requestedUID
        )
    }
    throw DeviceResolutionError("device UID not found: \(requestedUID)")
}

private func deviceByName(_ requestedName: String) throws -> ResolvedAudioDevice {
    let devices = try audioDeviceIDs().compactMap { device -> ResolvedAudioDevice? in
        guard let name = deviceStringProperty(device, kAudioObjectPropertyName),
              let uid = deviceStringProperty(device, kAudioDevicePropertyDeviceUID) else { return nil }
        return ResolvedAudioDevice(id: device, name: name, uid: uid)
    }
    if let exact = devices.first(where: {
        $0.name.caseInsensitiveCompare(requestedName) == .orderedSame
    }) {
        return exact
    }
    if let partial = devices.first(where: {
        $0.name.localizedCaseInsensitiveContains(requestedName)
    }) {
        return partial
    }
    throw DeviceResolutionError("device not found: \(requestedName)")
}

private func resolveDevice(name: String, uid: String?) throws -> ResolvedAudioDevice {
    // UID指定時は名前へフォールバックしない。stale/missing UIDを別デバイスへ誤配線しないため。
    if let uid { return try deviceByUID(uid) }
    return try deviceByName(name)
}

private func optionValue(_ flag: String, in args: [String]) -> String? {
    guard let index = args.firstIndex(of: flag), index + 1 < args.count else { return nil }
    return args[index + 1]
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
        fail("usage: audio-play --stream <device> <inputRate> [prerollMs] [rePrerollMs] [rebufferAfterMs] [declickMs] [activityHangoverMs] [--device-uid <uid>]")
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

    let device: ResolvedAudioDevice
    do {
        device = try resolveDevice(name: args[2], uid: optionValue("--device-uid", in: args))
    } catch {
        fail(String(describing: error))
    }

    let state = StreamPlayerState(
        capacity: inputRate * 30,
        preroll: toFrames(prerollMs),
        rePreroll: toFrames(rePrerollMs),
        rebufferAfter: toFrames(rebufferAfterMs),
        declickRamp: toFrames(declickMs),
        activityHangover: toFrames(activityHangoverMs)
    )

    let engine = AVAudioEngine()
    var devId = device.id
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
    emitLine(["ok": true, "device": device.name, "deviceUID": device.uid, "inputRate": inputRate])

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
guard args.count >= 3 else { fail("usage: audio-play <device> <wav path> [gain] [--device-uid <uid>]") }
let gain = args.count > 3 ? (Float(args[3]) ?? 1.0) : 1.0
private let device: ResolvedAudioDevice
do {
    device = try resolveDevice(name: args[1], uid: optionValue("--device-uid", in: args))
} catch {
    fail(String(describing: error))
}

let engine = AVAudioEngine()
var devId = device.id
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
    emitLine(["ok": true, "device": device.name, "deviceUID": device.uid, "seconds": seconds, "gain": gain])
    Thread.sleep(forTimeInterval: seconds + 0.5)
    engine.stop()
} catch {
    fail("playback failed: \(error.localizedDescription)")
}
