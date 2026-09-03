// 指定したCoreAudio入力デバイスを直接取り込み、mono PCM16でstdoutへ流す。
// usage: audio-feed "<device name substring>" [inputGain] [inputGate] [voiceProcessing] [outputRate] [chunkFrames] [--device-uid <uid>]
//   outputRate/chunkFramesの既定は 24000 / 480(=20ms。S17 live用の従来値と互換)。
//   S33-4a: mainのマイク取込セッションは 48000 / 2400(=50ms。rendererの旧48k取込と同形式)で使う。
// build: swiftc -O scripts/audio-feed.swift -o vendor/bin/audio-feed
import AudioToolbox
import CoreAudio
import Darwin
import Foundation

private let defaultOutputRate: UInt32 = 24_000
private let defaultOutputChunkFrames = 480

private struct FeedError: Error, CustomStringConvertible {
    let description: String

    init(_ description: String) {
        self.description = description
    }
}

private func address(
    _ selector: AudioObjectPropertySelector,
    _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain
    )
}

private func check(_ status: OSStatus, _ operation: String) throws {
    guard status == noErr else {
        throw FeedError("\(operation) failed (OSStatus \(status))")
    }
}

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

private func outputStreamCount(_ device: AudioDeviceID) -> Int {
    var property = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(device, &property, 0, nil, &size) == noErr else { return 0 }
    return Int(size) / MemoryLayout<AudioStreamID>.size
}

private func nominalSampleRate(_ device: AudioDeviceID) throws -> Float64 {
    var property = address(kAudioDevicePropertyNominalSampleRate)
    var rate = Float64(0)
    var size = UInt32(MemoryLayout<Float64>.size)
    try check(
        AudioObjectGetPropertyData(device, &property, 0, nil, &size, &rate),
        "AudioObjectGetPropertyData(nominal sample rate)"
    )
    guard rate > 0, rate <= Float64(UInt32.max) else {
        throw FeedError("invalid device sample rate: \(rate)")
    }
    return rate
}

// EpiAgent feeder/src/audio.cpp StreamingResamplerのステートフル線形補間を移植。
private final class StreamingResampler {
    private let inputRate: UInt32
    private let outputRate: UInt32
    private var sourcePosition = 0.0
    private var carry: [Float] = []

    init(inputRate: UInt32, outputRate: UInt32) {
        self.inputRate = inputRate
        self.outputRate = outputRate
    }

    func process(_ input: [Float]) -> [Float] {
        if inputRate == outputRate {
            return input
        }

        let combined = carry + input
        guard combined.count >= 2 else {
            carry = combined
            return []
        }

        var output: [Float] = []
        let step = Double(inputRate) / Double(outputRate)
        while sourcePosition + 1.0 < Double(combined.count) {
            let index = Int(sourcePosition)
            let fraction = sourcePosition - Double(index)
            let value = combined[index]
                + Float(Double(combined[index + 1] - combined[index]) * fraction)
            output.append(value)
            sourcePosition += step
        }

        // Swiftでは配列範囲外indexがトラップになるため、C++のend位置までに制限する。
        let keepFrom = min(Int(sourcePosition), combined.count)
        carry = Array(combined[keepFrom...])
        sourcePosition -= Double(keepFrom)
        return output
    }
}

private final class CaptureBuffer {
    private let lock = NSLock()
    private var samples: [Float] = []
    let available = DispatchSemaphore(value: 0)
    var audioUnit: AudioUnit!

    func append(_ pointer: UnsafePointer<Float>, count: Int) {
        lock.lock()
        samples.append(contentsOf: UnsafeBufferPointer(start: pointer, count: count))
        lock.unlock()
        available.signal()
    }

    func takeAll() -> [Float] {
        lock.lock()
        let result = samples
        samples.removeAll(keepingCapacity: true)
        lock.unlock()
        return result
    }
}

private final class StopState {
    private let lock = NSLock()
    private var stopped = false

    func stop() {
        lock.lock()
        stopped = true
        lock.unlock()
    }

    func isStopped() -> Bool {
        lock.lock()
        let result = stopped
        lock.unlock()
        return result
    }
}

private func statusJSON(_ object: [String: Any]) -> Data {
    var data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"ok\":false,\"error\":\"JSON encoding failed\"}".utf8)
    data.append(0x0a)
    return data
}

private func pcm16Bytes(_ samples: ArraySlice<Float>) -> Data {
    var data = Data(capacity: samples.count * MemoryLayout<Int16>.size)
    for sample in samples {
        let clamped = min(max(sample, -1.0), 1.0)
        let converted = Int32((Double(clamped) * 32_767.0).rounded())
        let pcm = Int16(clamping: converted)
        let value = UInt16(bitPattern: pcm)
        data.append(UInt8(value & 0xff))
        data.append(UInt8((value >> 8) & 0xff))
    }
    return data
}

private func streamCapturedAudio(
    capture: CaptureBuffer,
    captureRate: UInt32,
    outputRate: UInt32,
    outputChunkFrames: Int,
    inputGain: Float,
    inputGate: Float
) {
    let stopped = StopState()
    signal(SIGTERM, SIG_IGN)
    let signalSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global(qos: .userInteractive))
    signalSource.setEventHandler {
        stopped.stop()
        capture.available.signal()
    }
    signalSource.resume()

    let stdinSource = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .global(qos: .userInteractive))
    stdinSource.setEventHandler {
        var byte: UInt8 = 0
        let count = Darwin.read(STDIN_FILENO, &byte, 1)
        if count == 0 || (count < 0 && errno != EINTR && errno != EAGAIN) {
            stopped.stop()
            capture.available.signal()
        }
    }
    stdinSource.setCancelHandler {}
    stdinSource.resume()

    let resampler = StreamingResampler(inputRate: captureRate, outputRate: outputRate)
    var pending: [Float] = []
    var gateOpenUntil = DispatchTime.now()

    while !stopped.isStopped() {
        capture.available.wait()
        if stopped.isStopped() { break }

        var captured = capture.takeAll()
        if captured.isEmpty { continue }

        for index in captured.indices {
            captured[index] = min(max(captured[index] * inputGain, -1.0), 1.0)
        }

        if inputGate > 0 {
            var peak: Float = 0
            var squareSum = 0.0
            for sample in captured {
                peak = max(peak, abs(sample))
                squareSum += Double(sample) * Double(sample)
            }
            let rms = sqrt(squareSum / Double(captured.count))
            let now = DispatchTime.now()
            if rms >= Double(inputGate) || peak >= inputGate * 4 {
                gateOpenUntil = now + .milliseconds(700)
            } else if now > gateOpenUntil {
                captured = [Float](repeating: 0, count: captured.count)
            }
        }

        pending.append(contentsOf: resampler.process(captured))
        while pending.count >= outputChunkFrames {
            let bytes = pcm16Bytes(pending.prefix(outputChunkFrames))
            FileHandle.standardOutput.write(bytes)
            pending.removeFirst(outputChunkFrames)
        }
    }

    stdinSource.cancel()
    signalSource.cancel()
}

private func run() throws {
    let arguments = Array(CommandLine.arguments.dropFirst())
    guard !arguments.isEmpty else {
        throw FeedError(
            "usage: audio-feed \"<device name substring>\" [inputGain] [inputGate] [voiceProcessing] [outputRate] [chunkFrames] [--device-uid <uid>]"
        )
    }

    let requestedName = arguments[0]
    let requestedUID = optionValue("--device-uid", in: arguments)
    guard let inputGain = Float(arguments.count > 1 ? arguments[1] : "1.0") else {
        throw FeedError("invalid inputGain")
    }
    guard let inputGate = Float(arguments.count > 2 ? arguments[2] : "0") else {
        throw FeedError("invalid inputGate")
    }
    // S28-1: 音響AEC(Apple VoiceProcessingIO)。1でVPIO、省略/0で従来のraw HAL入力。
    // VPIOはmacOSでは同一出力デバイスに鳴っている他アプリ音声(会議アプリの相手音声・
    // AI音声のスピーカー漏れ)をマイク信号から打ち消す(Kanary/FaceTimeと同方式)
    let voiceProcessing = (arguments.count > 3 ? arguments[3] : "0") == "1"
    // S33-4a: 出力レート/チャンク長は引数で指定可能(省略時は従来の24kHz/480=live互換)。
    // gain/gate/VPIOの意味論は出力レートに依存しない(取込・ゲート処理はネイティブレートで行う)
    guard
        let outputRate = UInt32(
            arguments.count > 4 ? arguments[4] : String(defaultOutputRate)
        ), outputRate > 0
    else {
        throw FeedError("invalid outputRate")
    }
    guard
        let outputChunkFrames = Int(
            arguments.count > 5
                ? arguments[5] : String(defaultOutputChunkFrames)
        ), outputChunkFrames > 0
    else {
        throw FeedError("invalid chunkFrames")
    }

    let device = try resolveDevice(name: requestedName, uid: requestedUID)
    let nativeRate = try nominalSampleRate(device.id)
    let captureRate = UInt32(nativeRate.rounded())

    var componentDescription = AudioComponentDescription(
        componentType: kAudioUnitType_Output,
        componentSubType: voiceProcessing ? kAudioUnitSubType_VoiceProcessingIO
                                          : kAudioUnitSubType_HALOutput,
        componentManufacturer: kAudioUnitManufacturer_Apple,
        componentFlags: 0,
        componentFlagsMask: 0
    )
    guard let component = AudioComponentFindNext(nil, &componentDescription) else {
        throw FeedError("audio component not found")
    }

    var optionalUnit: AudioUnit?
    try check(AudioComponentInstanceNew(component, &optionalUnit), "AudioComponentInstanceNew")
    guard let audioUnit = optionalUnit else {
        throw FeedError("AudioComponentInstanceNew returned no audio unit")
    }

    var initialized = false
    var started = false
    defer {
        if started { AudioOutputUnitStop(audioUnit) }
        if initialized { AudioUnitUninitialize(audioUnit) }
        AudioComponentInstanceDispose(audioUnit)
    }

    var one: UInt32 = 1
    try check(
        AudioUnitSetProperty(
            audioUnit,
            kAudioOutputUnitProperty_EnableIO,
            kAudioUnitScope_Input,
            1,
            &one,
            UInt32(MemoryLayout<UInt32>.size)
        ),
        "AudioUnitSetProperty(enable input)"
    )
    // 出力ストリームを持たないデバイス(内蔵マイク等)は出力IOを無効化しないと
    // CurrentDevice設定が-10851で失敗する。出力持ち(仮想マイク/ヘッドセット)は
    // 無効化するとこの環境で入力コールバックが発火しない実測のため有効のままにする
    if outputStreamCount(device.id) == 0 {
        var zero: UInt32 = 0
        try check(
            AudioUnitSetProperty(
                audioUnit,
                kAudioOutputUnitProperty_EnableIO,
                kAudioUnitScope_Output,
                0,
                &zero,
                UInt32(MemoryLayout<UInt32>.size)
            ),
            "AudioUnitSetProperty(disable output)"
        )
    }

    var deviceID = device.id
    try check(
        AudioUnitSetProperty(
            audioUnit,
            kAudioOutputUnitProperty_CurrentDevice,
            kAudioUnitScope_Global,
            0,
            &deviceID,
            UInt32(MemoryLayout<AudioDeviceID>.size)
        ),
        "AudioUnitSetProperty(current device)"
    )

    if voiceProcessing {
        // 自前ゲイン(inputGain)と干渉しないようVPIOのAGCは切る。失敗は非致命
        var agcOff: UInt32 = 0
        _ = AudioUnitSetProperty(
            audioUnit,
            kAUVoiceIOProperty_VoiceProcessingEnableAGC,
            kAudioUnitScope_Global,
            1,
            &agcOff,
            UInt32(MemoryLayout<UInt32>.size)
        )
    }

    var format = AudioStreamBasicDescription(
        mSampleRate: nativeRate,
        mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: UInt32(MemoryLayout<Float>.size),
        mFramesPerPacket: 1,
        mBytesPerFrame: UInt32(MemoryLayout<Float>.size),
        mChannelsPerFrame: 1,
        mBitsPerChannel: UInt32(MemoryLayout<Float>.size * 8),
        mReserved: 0
    )
    try check(
        AudioUnitSetProperty(
            audioUnit,
            kAudioUnitProperty_StreamFormat,
            kAudioUnitScope_Output,
            1,
            &format,
            UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        ),
        "AudioUnitSetProperty(stream format)"
    )

    let capture = CaptureBuffer()
    capture.audioUnit = audioUnit
    var callback = AURenderCallbackStruct(
        inputProc: { refCon, flags, timestamp, _, frameCount, _ in
            let capture = Unmanaged<CaptureBuffer>.fromOpaque(refCon).takeUnretainedValue()
            var buffers = AudioBufferList(
                mNumberBuffers: 1,
                mBuffers: AudioBuffer(
                    mNumberChannels: 1,
                    mDataByteSize: frameCount * UInt32(MemoryLayout<Float>.size),
                    mData: nil
                )
            )
            let status = AudioUnitRender(capture.audioUnit, flags, timestamp, 1, frameCount, &buffers)
            if status == noErr, let data = buffers.mBuffers.mData {
                capture.append(
                    data.assumingMemoryBound(to: Float.self),
                    count: Int(frameCount)
                )
            }
            return status
        },
        inputProcRefCon: UnsafeMutableRawPointer(Unmanaged.passUnretained(capture).toOpaque())
    )
    try check(
        AudioUnitSetProperty(
            audioUnit,
            kAudioOutputUnitProperty_SetInputCallback,
            kAudioUnitScope_Global,
            0,
            &callback,
            UInt32(MemoryLayout<AURenderCallbackStruct>.size)
        ),
        "AudioUnitSetProperty(input callback)"
    )

    try check(AudioUnitInitialize(audioUnit), "AudioUnitInitialize")
    initialized = true
    try check(AudioOutputUnitStart(audioUnit), "AudioOutputUnitStart")
    started = true

    FileHandle.standardError.write(statusJSON([
        "ok": true,
        "device": device.name,
        "deviceUID": device.uid,
        "rate": captureRate,
        "outputRate": outputRate,
        "voiceProcessing": voiceProcessing,
    ]))
    streamCapturedAudio(
        capture: capture,
        captureRate: captureRate,
        outputRate: outputRate,
        outputChunkFrames: outputChunkFrames,
        inputGain: inputGain,
        inputGate: inputGate
    )
}

do {
    try run()
} catch {
    FileHandle.standardError.write(statusJSON([
        "ok": false,
        "error": String(describing: error),
    ]))
    exit(1)
}
