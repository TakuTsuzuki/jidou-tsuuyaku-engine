// 任意入力デバイスのRMSを定期出力する診断モニタ。
// usage: audio-monitor "<device name substring>" [intervalMs]
// stdout: "<epochMs> <rms>"。PCM未観測は nan、実際の無音だけが 0。
// stderr: 起動結果・観測状態の変化・失敗をJSON行で出す。失敗時は非ゼロ終了。
// IOコールバック内では集計のみ(印字・I/O禁止)。
import AudioToolbox
import CoreAudio
import Foundation

struct MonitorError: Error {
    let operation: String
    let status: OSStatus?
    let message: String
    init(_ operation: String, _ message: String, status: OSStatus? = nil) {
        self.operation = operation; self.message = message; self.status = status
    }
}

func emit(_ event: [String: Any]) {
    FileHandle.standardError.write(try! JSONSerialization.data(withJSONObject: event) + Data([10]))
}

func report(_ error: MonitorError) {
    var event: [String: Any] = ["ok": false, "operation": error.operation, "error": error.message]
    if let status = error.status { event["status"] = status }
    emit(event)
}

func check(_ status: OSStatus, _ operation: String) throws {
    if status != noErr { throw MonitorError(operation, "CoreAudio operation failed", status: status) }
}

func addr(_ sel: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func deviceByName(_ contains: String) throws -> AudioDeviceID {
    var a = addr(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    try check(AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size), "list-size")
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    try check(AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size, &ids), "list-devices")
    for id in ids {
        var na = addr(kAudioObjectPropertyName)
        var cf: CFString? = nil
        var s = UInt32(MemoryLayout<CFString?>.size)
        let status = withUnsafeMutablePointer(to: &cf) { AudioObjectGetPropertyData(id, &na, 0, nil, &s, $0) }
        try check(status, "device-name")
        if let name = cf as String?, name.contains(contains) { return id }
    }
    throw MonitorError("find-device", "device not found: \(contains)")
}

final class Acc {
    var unit: AudioUnit!
    let lock = NSLock()
    let wake = DispatchSemaphore(value: 0)
    var sumSq = Double(0)
    var count = 0
    var callbacks = 0
    var renderError: OSStatus?
    var stopped = false
}
// Keep callback storage alive through cleanup, even if CoreAudio refuses disposal.
let acc = Acc()

func run() -> Int32 {
    var unit: AudioUnit?
    var initialized = false
    var started = false
    var exitCode: Int32 = 0
    var reportedRenderError = false
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let signals = [SIGTERM, SIGINT].map { number -> DispatchSourceSignal in
        let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
        source.setEventHandler {
            acc.lock.lock(); acc.stopped = true; acc.lock.unlock()
            acc.wake.signal()
        }
        source.resume()
        return source
    }

    do {
        guard CommandLine.arguments.count > 1,
              !CommandLine.arguments[1].isEmpty,
              let intervalMs = UInt32(CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "100"),
              intervalMs > 0 else {
            throw MonitorError("arguments", "usage: audio-monitor \"<device name substring>\" [positive intervalMs]")
        }
        let name = CommandLine.arguments[1]
        var device = try deviceByName(name)
        var rate = Float64(0)
        var ra = addr(kAudioDevicePropertyNominalSampleRate)
        var rs = UInt32(MemoryLayout<Float64>.size)
        try check(AudioObjectGetPropertyData(device, &ra, 0, nil, &rs, &rate), "sample-rate")
        guard rate.isFinite, rate > 0 else { throw MonitorError("sample-rate", "invalid device sample rate") }

        var desc = AudioComponentDescription(componentType: kAudioUnitType_Output, componentSubType: kAudioUnitSubType_HALOutput, componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
        guard let component = AudioComponentFindNext(nil, &desc) else { throw MonitorError("find-component", "HAL output component unavailable") }
        try check(AudioComponentInstanceNew(component, &unit), "create-unit")
        guard let audioUnit = unit else { throw MonitorError("create-unit", "CoreAudio returned no unit") }
        var one: UInt32 = 1, zero: UInt32 = 0
        try check(AudioUnitSetProperty(audioUnit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, &one, 4), "enable-input")
        try check(AudioUnitSetProperty(audioUnit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Output, 0, &zero, 4), "disable-output")
        try check(AudioUnitSetProperty(audioUnit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size)), "set-device")
        var format = AudioStreamBasicDescription(mSampleRate: rate, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 4, mFramesPerPacket: 1, mBytesPerFrame: 4, mChannelsPerFrame: 1, mBitsPerChannel: 32, mReserved: 0)
        try check(AudioUnitSetProperty(audioUnit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, &format, UInt32(MemoryLayout<AudioStreamBasicDescription>.size)), "set-format")
        acc.unit = audioUnit
        var callback = AURenderCallbackStruct(inputProc: { (ref, flags, timestamp, _, frames, _) -> OSStatus in
            let current = Unmanaged<Acc>.fromOpaque(ref).takeUnretainedValue()
            var buffers = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 1, mDataByteSize: frames * 4, mData: nil))
            var status = AudioUnitRender(current.unit, flags, timestamp, 1, frames, &buffers)
            var sum = Double(0)
            if status == noErr, frames > 0 {
                if let data = buffers.mBuffers.mData, buffers.mBuffers.mDataByteSize >= frames * 4 {
                    let samples = data.assumingMemoryBound(to: Float32.self)
                    for i in 0..<Int(frames) { let value = Double(samples[i]); sum += value * value }
                } else { status = kAudio_ParamError }
            }
            current.lock.lock()
            current.callbacks += 1
            if status == noErr {
                current.sumSq += sum; current.count += Int(frames)
            } else if current.renderError == nil { current.renderError = status }
            current.lock.unlock()
            if status != noErr { current.wake.signal() }
            return status
        }, inputProcRefCon: Unmanaged.passUnretained(acc).toOpaque())
        try check(AudioUnitSetProperty(audioUnit, kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 0, &callback, UInt32(MemoryLayout<AURenderCallbackStruct>.size)), "set-callback")
        try check(AudioUnitInitialize(audioUnit), "initialize")
        initialized = true
        try check(AudioOutputUnitStart(audioUnit), "start")
        started = true
        emit(["ok": true, "device": name, "rate": rate])
        setbuf(stdout, nil)
        var previousState: String?
        while true {
            _ = acc.wake.wait(timeout: .now() + Double(intervalMs) / 1000.0)
            acc.lock.lock()
            let sum = acc.sumSq, count = acc.count, callbacks = acc.callbacks
            let error = acc.renderError, stopped = acc.stopped
            acc.sumSq = 0; acc.count = 0; acc.callbacks = 0
            acc.lock.unlock()
            if let error { try check(error, "render") }
            if stopped { break }
            let state = count > 0 ? "samples" : (callbacks > 0 ? "no-samples" : "no-callback")
            if state != previousState {
                emit(["event": "observation", "state": state, "callbacks": callbacks, "frames": count])
                previousState = state
            }
            let rms = count > 0 ? String(format: "%.5f", (sum / Double(count)).squareRoot()) : "nan"
            print("\(Int(Date().timeIntervalSince1970 * 1000)) \(rms)")
        }
    } catch {
        let failure = error as? MonitorError ?? MonitorError("monitor", String(describing: error))
        report(failure)
        reportedRenderError = failure.operation == "render"
        exitCode = 1
    }

    // Every admitted lifecycle stage is unwound, even if an earlier cleanup fails.
    if let unit {
        func cleanup(_ status: OSStatus, _ operation: String) {
            do { try check(status, operation) } catch { report(error as! MonitorError); exitCode = 1 }
        }
        if started { cleanup(AudioOutputUnitStop(unit), "stop") }
        if initialized { cleanup(AudioUnitUninitialize(unit), "uninitialize") }
        cleanup(AudioComponentInstanceDispose(unit), "dispose")
    }
    // A callback can fail while stop is quiescing the unit.
    acc.lock.lock(); let finalRenderError = acc.renderError; acc.lock.unlock()
    if let finalRenderError, !reportedRenderError {
        report(MonitorError("render", "CoreAudio operation failed", status: finalRenderError))
        exitCode = 1
    }
    signals.forEach { $0.cancel() }
    return exitCode
}

exit(run())
