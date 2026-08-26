// 指定CoreAudioデバイスの入力を、アプリとは完全に別のHALクライアントとしてWAV録音する。
// build: swiftc -O scripts/audio-record.swift -o vendor/bin/audio-record
// usage: audio-record "<device>" <outfile.wav> [--device-uid <uid>] [--seconds N | --until-sigterm] [--channels 2]
import CoreAudio
import Darwin
import Foundation

private struct RecordError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

private func propertyAddress(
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
    guard status == noErr else { throw RecordError("\(operation) failed (OSStatus \(status))") }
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

private func inputFormat(_ device: AudioDeviceID) throws -> AudioStreamBasicDescription {
    var address = propertyAddress(kAudioDevicePropertyStreamFormat, kAudioObjectPropertyScopeInput)
    var format = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    try check(
        AudioObjectGetPropertyData(device, &address, 0, nil, &size, &format),
        "read input stream format"
    )
    guard format.mFormatID == kAudioFormatLinearPCM,
          format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          format.mBitsPerChannel == 32,
          format.mSampleRate > 0 else {
        throw RecordError(
            "device input is not Float32 linear PCM " +
            "(format=\(format.mFormatID), flags=\(format.mFormatFlags), bits=\(format.mBitsPerChannel))"
        )
    }
    return format
}

private final class CaptureQueue {
    private let lock = NSLock()
    private var chunks: [[Float]] = []
    let available = DispatchSemaphore(value: 0)
    let channels: Int

    init(channels: Int) { self.channels = channels }

    func append(_ inputData: UnsafePointer<AudioBufferList>) {
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inputData))
        guard !buffers.isEmpty else { return }
        let frameCounts = buffers.compactMap { buffer -> Int? in
            guard buffer.mData != nil, buffer.mNumberChannels > 0 else { return nil }
            return Int(buffer.mDataByteSize) / (Int(buffer.mNumberChannels) * MemoryLayout<Float>.size)
        }
        guard let frameCount = frameCounts.min(), frameCount > 0 else { return }

        var interleaved = [Float](repeating: 0, count: frameCount * channels)
        var destinationChannel = 0
        for buffer in buffers where destinationChannel < channels {
            guard let data = buffer.mData else { continue }
            let sourceChannels = Int(buffer.mNumberChannels)
            let samples = data.assumingMemoryBound(to: Float.self)
            let copyChannels = min(sourceChannels, channels - destinationChannel)
            for frame in 0..<frameCount {
                for channel in 0..<copyChannels {
                    interleaved[frame * channels + destinationChannel + channel] =
                        samples[frame * sourceChannels + channel]
                }
            }
            destinationChannel += copyChannels
        }

        lock.lock()
        chunks.append(interleaved)
        lock.unlock()
        available.signal()
    }

    func drain() -> [[Float]] {
        lock.lock()
        let result = chunks
        chunks.removeAll(keepingCapacity: true)
        lock.unlock()
        return result
    }
}

private final class StopState {
    private let lock = NSLock()
    private var value = false

    func stop() {
        lock.lock()
        value = true
        lock.unlock()
    }

    func isStopped() -> Bool {
        lock.lock()
        let result = value
        lock.unlock()
        return result
    }
}

private final class FloatWavWriter {
    private let handle: FileHandle
    private let sampleRate: UInt32
    private let channels: UInt16
    private(set) var dataBytes: UInt64 = 0

    init(path: String, sampleRate: UInt32, channels: UInt16) throws {
        self.sampleRate = sampleRate
        self.channels = channels
        let url = URL(fileURLWithPath: path)
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
            throw RecordError("cannot create output file: \(path)")
        }
        handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: 0)
        try handle.write(contentsOf: Self.header(dataBytes: 0, sampleRate: sampleRate, channels: channels))
    }

    func append(_ samples: [Float]) throws {
        guard dataBytes + UInt64(samples.count * 4) <= UInt64(UInt32.max) - 36 else {
            throw RecordError("WAV exceeded the 4 GiB RIFF limit")
        }
        var bytes = Data(capacity: samples.count * 4)
        for sample in samples {
            var bits = sample.bitPattern.littleEndian
            withUnsafeBytes(of: &bits) { bytes.append(contentsOf: $0) }
        }
        try handle.write(contentsOf: bytes)
        dataBytes += UInt64(bytes.count)
    }

    func finish() throws {
        try handle.seek(toOffset: 0)
        try handle.write(
            contentsOf: Self.header(
                dataBytes: UInt32(dataBytes),
                sampleRate: sampleRate,
                channels: channels
            )
        )
        try handle.synchronize()
        try handle.close()
    }

    private static func header(dataBytes: UInt32, sampleRate: UInt32, channels: UInt16) -> Data {
        var data = Data()
        func ascii(_ text: String) { data.append(contentsOf: text.utf8) }
        func u16(_ value: UInt16) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        func u32(_ value: UInt32) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        ascii("RIFF"); u32(36 + dataBytes); ascii("WAVE")
        ascii("fmt "); u32(16); u16(3); u16(channels) // format 3 = IEEE Float
        u32(sampleRate)
        u32(sampleRate * UInt32(channels) * 4)
        u16(channels * 4); u16(32)
        ascii("data"); u32(dataBytes)
        return data
    }
}

private struct Options {
    let device: String
    let deviceUID: String?
    let output: String
    let seconds: Double?
    let channels: Int
}

private let usage = """
usage: audio-record "<device>" <outfile.wav> [--device-uid <uid>] [--seconds N | --until-sigterm] [--channels 2]

Records the named CoreAudio input as IEEE Float32 WAV at the device's current sample rate.
The default duration is --until-sigterm; SIGTERM finalizes the WAV header before exit.
  --seconds N       stop after N seconds
  --until-sigterm   record until SIGTERM (default)
  --channels N      record the first N input channels (default: 2)
  --device-uid UID  bind the exact CoreAudio device UID (no name fallback)
  --self-test-wav P write a short device-free WAV for header verification
  -h, --help        show this help
"""

private func parseOptions() throws -> Options {
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["-h"] || args == ["--help"] {
        print(usage)
        exit(0)
    }
    if args.count == 2, args[0] == "--self-test-wav" {
        let writer = try FloatWavWriter(path: args[1], sampleRate: 48_000, channels: 2)
        var samples: [Float] = []
        for frame in 0..<4_800 {
            let value = Float(sin(2 * Double.pi * 440 * Double(frame) / 48_000)) * 0.1
            samples.append(value); samples.append(value)
        }
        try writer.append(samples)
        try writer.finish()
        print("{\"ok\":true,\"selfTest\":true,\"path\":\"\(args[1])\",\"rate\":48000,\"channels\":2}")
        exit(0)
    }
    guard args.count >= 2 else { throw RecordError(usage) }

    var seconds: Double?
    var untilSignal = false
    var channels = 2
    let deviceUID = optionValue("--device-uid", in: args)
    var index = 2
    while index < args.count {
        switch args[index] {
        case "--seconds":
            guard !untilSignal, index + 1 < args.count,
                  let value = Double(args[index + 1]), value > 0 else {
                throw RecordError("--seconds requires a positive number and cannot be combined with --until-sigterm")
            }
            seconds = value
            index += 2
        case "--until-sigterm":
            guard seconds == nil else {
                throw RecordError("--until-sigterm cannot be combined with --seconds")
            }
            untilSignal = true
            index += 1
        case "--channels":
            guard index + 1 < args.count, let value = Int(args[index + 1]), value > 0 else {
                throw RecordError("--channels requires a positive integer")
            }
            channels = value
            index += 2
        case "--device-uid":
            guard index + 1 < args.count, !args[index + 1].isEmpty else {
                throw RecordError("--device-uid requires a UID")
            }
            index += 2
        default:
            throw RecordError("unknown option: \(args[index])\n\(usage)")
        }
    }
    return Options(
        device: args[0],
        deviceUID: deviceUID,
        output: args[1],
        seconds: seconds,
        channels: channels
    )
}

private func emit(_ object: [String: Any], to handle: FileHandle = .standardError) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(0x0a)
    handle.write(data)
}

private func run(_ options: Options) throws {
    let device = try resolveDevice(name: options.device, uid: options.deviceUID)
    let format = try inputFormat(device.id)
    let availableChannels = Int(format.mChannelsPerFrame)
    guard options.channels <= availableChannels else {
        throw RecordError(
            "requested \(options.channels) channels, but \(device.name) exposes \(availableChannels) input channels"
        )
    }
    let roundedRate = format.mSampleRate.rounded()
    guard roundedRate > 0, roundedRate <= Double(UInt32.max) else {
        throw RecordError("invalid sample rate: \(format.mSampleRate)")
    }
    let sampleRate = UInt32(roundedRate)
    let queue = CaptureQueue(channels: options.channels)
    let stop = StopState()
    let writer = try FloatWavWriter(
        path: options.output,
        sampleRate: sampleRate,
        channels: UInt16(options.channels)
    )

    let callback: AudioDeviceIOProc = { _, _, inputData, _, _, _, clientData in
        guard let clientData else { return noErr }
        Unmanaged<CaptureQueue>.fromOpaque(clientData).takeUnretainedValue().append(inputData)
        return noErr
    }
    var ioProcID: AudioDeviceIOProcID?
    try check(
        AudioDeviceCreateIOProcID(
            device.id,
            callback,
            UnsafeMutableRawPointer(Unmanaged.passUnretained(queue).toOpaque()),
            &ioProcID
        ),
        "AudioDeviceCreateIOProcID"
    )
    guard let ioProcID else { throw RecordError("AudioDeviceCreateIOProcID returned no IOProcID") }

    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global(qos: .userInitiated))
    let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global(qos: .userInitiated))
    for source in [termSource, intSource] {
        source.setEventHandler { stop.stop(); queue.available.signal() }
        source.resume()
    }

    var started = false
    defer {
        if started { AudioDeviceStop(device.id, ioProcID) }
        AudioDeviceDestroyIOProcID(device.id, ioProcID)
        termSource.cancel(); intSource.cancel()
    }
    try check(AudioDeviceStart(device.id, ioProcID), "AudioDeviceStart")
    started = true
    emit([
        "ok": true,
        "device": device.name,
        "deviceUID": device.uid,
        "path": options.output,
        "rate": sampleRate,
        "channels": options.channels
    ])

    let deadline = options.seconds.map { Date().addingTimeInterval($0) }
    while !stop.isStopped() {
        if let deadline, Date() >= deadline { stop.stop() }
        _ = queue.available.wait(timeout: .now() + .milliseconds(100))
        for chunk in queue.drain() { try writer.append(chunk) }
    }
    try check(AudioDeviceStop(device.id, ioProcID), "AudioDeviceStop")
    started = false
    for chunk in queue.drain() { try writer.append(chunk) }
    try writer.finish()
    emit(["ok": true, "finished": true, "dataBytes": writer.dataBytes])
}

do {
    try run(parseOptions())
} catch {
    emit(["ok": false, "error": String(describing: error)])
    exit(2)
}
