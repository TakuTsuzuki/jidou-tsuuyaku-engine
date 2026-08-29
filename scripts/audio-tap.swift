// Core Audio のプロセスタップでシステム出力を取得するヘルパー(R15)。
// stdout: PCM16 / 16 kHz / mono (50 ms = 1,600 bytes ごと)
// stderr: 起動状態を表す1行JSON
// ビルド: swiftc -O scripts/audio-tap.swift -o vendor/bin/audio-tap
import CoreAudio
import Darwin
import Foundation

private let systemObject = AudioObjectID(kAudioObjectSystemObject)
private let outputSampleRate = 16_000.0
private let outputSamplesPerWrite = 800

private struct TapFailure: Error, CustomStringConvertible {
    let description: String

    init(_ description: String) {
        self.description = description
    }
}

private func statusDescription(_ status: OSStatus) -> String {
    let raw = UInt32(bitPattern: status)
    let bytes = [
        UInt8((raw >> 24) & 0xff),
        UInt8((raw >> 16) & 0xff),
        UInt8((raw >> 8) & 0xff),
        UInt8(raw & 0xff)
    ]
    let printable = bytes.allSatisfy { $0 >= 32 && $0 <= 126 }
    let fourCC = printable ? " ('\(String(bytes: bytes, encoding: .ascii)!)')" : ""
    return "OSStatus \(status)\(fourCC)"
}

private func emitStatus(_ value: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
    data.append(0x0a)
    FileHandle.standardError.write(data)
}

private func propertyAddress(
    _ selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain
    )
}

private func currentProcessObjectID() throws -> AudioObjectID? {
    var address = propertyAddress(kAudioHardwarePropertyTranslatePIDToProcessObject)
    var pid = getpid()
    var objectID = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = withUnsafePointer(to: &pid) { qualifier in
        AudioObjectGetPropertyData(
            systemObject,
            &address,
            UInt32(MemoryLayout<pid_t>.size),
            qualifier,
            &size,
            &objectID
        )
    }
    guard status == noErr else {
        throw TapFailure("Could not resolve this process for exclusion: \(statusDescription(status))")
    }
    // 音声を出していないプロセスにはHALのProcess objectがまだ存在しない場合がある。
    return objectID == kAudioObjectUnknown ? nil : objectID
}

private func defaultOutputDeviceUID() throws -> String {
    var defaultAddress = propertyAddress(kAudioHardwarePropertyDefaultOutputDevice)
    var deviceID = AudioDeviceID(kAudioObjectUnknown)
    var deviceSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    let deviceStatus = AudioObjectGetPropertyData(
        systemObject,
        &defaultAddress,
        0,
        nil,
        &deviceSize,
        &deviceID
    )
    guard deviceStatus == noErr, deviceID != kAudioObjectUnknown else {
        throw TapFailure("Could not read default output device: \(statusDescription(deviceStatus))")
    }

    var uidAddress = propertyAddress(kAudioDevicePropertyDeviceUID)
    var uid: CFString?
    var uidSize = UInt32(MemoryLayout<CFString?>.size)
    let uidStatus = withUnsafeMutablePointer(to: &uid) { pointer in
        AudioObjectGetPropertyData(deviceID, &uidAddress, 0, nil, &uidSize, pointer)
    }
    guard uidStatus == noErr, let uid else {
        throw TapFailure("Could not read default output device UID: \(statusDescription(uidStatus))")
    }
    return uid as String
}

private func tapFormat(_ tapID: AudioObjectID) throws -> AudioStreamBasicDescription {
    var address = propertyAddress(kAudioTapPropertyFormat)
    var format = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    let status = AudioObjectGetPropertyData(tapID, &address, 0, nil, &size, &format)
    guard status == noErr else {
        throw TapFailure("Could not read tap format: \(statusDescription(status))")
    }
    guard format.mFormatID == kAudioFormatLinearPCM,
          format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          format.mBitsPerChannel == 32,
          format.mSampleRate > 0 else {
        throw TapFailure(
            "Unsupported tap format (format=\(format.mFormatID), flags=\(format.mFormatFlags), "
                + "bits=\(format.mBitsPerChannel), rate=\(format.mSampleRate))"
        )
    }
    return format
}

private func writeAll(_ bytes: UnsafeRawBufferPointer) -> Bool {
    guard let baseAddress = bytes.baseAddress else { return true }
    var written = 0
    while written < bytes.count {
        let result = Darwin.write(STDOUT_FILENO, baseAddress.advanced(by: written), bytes.count - written)
        if result > 0 {
            written += result
        } else if result < 0, errno == EINTR {
            continue
        } else {
            return false
        }
    }
    return true
}

@available(macOS 14.2, *)
private final class PCMConverter {
    private let sourceStep: Double
    private let onWriteFailure: () -> Void
    private var sourceSamples: [Float] = []
    private var sourcePosition = 0.0
    private var outputSamples: [Int16] = []

    init(sourceSampleRate: Double, onWriteFailure: @escaping () -> Void) {
        sourceStep = sourceSampleRate / outputSampleRate
        self.onWriteFailure = onWriteFailure
        sourceSamples.reserveCapacity(Int(sourceSampleRate / 20) + 2)
        outputSamples.reserveCapacity(outputSamplesPerWrite)
    }

    func consume(_ samples: [Float]) {
        sourceSamples.append(contentsOf: samples)

        while sourcePosition + 1 < Double(sourceSamples.count) {
            let lowerIndex = Int(sourcePosition)
            let fraction = Float(sourcePosition - Double(lowerIndex))
            let lower = sourceSamples[lowerIndex]
            let upper = sourceSamples[lowerIndex + 1]
            appendPCM16(lower + (upper - lower) * fraction)
            sourcePosition += sourceStep
        }

        // 次のコールバックとの境界を補間できるよう、末尾の1サンプルは残す。
        let consumed = min(Int(sourcePosition), max(0, sourceSamples.count - 1))
        if consumed > 0 {
            sourceSamples.removeFirst(consumed)
            sourcePosition -= Double(consumed)
        }
    }

    private func appendPCM16(_ sample: Float) {
        let clipped = max(-1, min(1, sample))
        let scaled = clipped < 0 ? clipped * 32_768 : clipped * 32_767
        outputSamples.append(Int16(scaled.rounded()))

        guard outputSamples.count == outputSamplesPerWrite else { return }
        let succeeded = outputSamples.withUnsafeBytes(writeAll)
        outputSamples.removeAll(keepingCapacity: true)
        if !succeeded {
            onWriteFailure()
        }
    }
}

@available(macOS 14.2, *)
private final class TapRunner {
    private let audioQueue = DispatchQueue(label: "com.takutsuzuki.audio-tap.capture", qos: .userInteractive)
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateDeviceID = AudioDeviceID(kAudioObjectUnknown)
    private var ioProcID: AudioDeviceIOProcID?
    private var converter: PCMConverter?
    private var signalSource: DispatchSourceSignal?
    private var stdinSource: DispatchSourceRead?
    private var shuttingDown = false
    private var deviceListenerBlock: AudioObjectPropertyListenerBlock?

    func start() throws {
        let excludedProcesses = try currentProcessObjectID().map { [$0] } ?? []
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: excludedProcesses)
        description.uuid = UUID()
        description.name = "自動通訳くん System Output Tap"
        description.isPrivate = true
        description.muteBehavior = .unmuted

        var createdTap = AudioObjectID(kAudioObjectUnknown)
        let tapStatus = AudioHardwareCreateProcessTap(description, &createdTap)
        guard tapStatus == noErr else {
            throw TapFailure(
                "Could not create system audio tap: \(statusDescription(tapStatus)). "
                    + "System Audio Recording permission may be denied; enable it in System Settings "
                    + "> Privacy & Security > Screen & System Audio Recording."
            )
        }
        guard createdTap != kAudioObjectUnknown else {
            throw TapFailure(
                "Core Audio returned no system audio tap. System Audio Recording permission is "
                    + "unavailable or denied; enable it in System Settings > Privacy & Security "
                    + "> Screen & System Audio Recording."
            )
        }
        tapID = createdTap

        do {
            let format = try tapFormat(tapID)
            let outputUID = try defaultOutputDeviceUID()
            let aggregateUID = "com.takutsuzuki.jido-tsuyaku.system-tap.\(UUID().uuidString)"
            let aggregateDescription: [String: Any] = [
                kAudioAggregateDeviceNameKey: "自動通訳くん System Tap",
                kAudioAggregateDeviceUIDKey: aggregateUID,
                kAudioAggregateDeviceMainSubDeviceKey: outputUID,
                kAudioAggregateDeviceIsPrivateKey: true,
                kAudioAggregateDeviceIsStackedKey: false,
                kAudioAggregateDeviceTapAutoStartKey: true,
                kAudioAggregateDeviceSubDeviceListKey: [[
                    kAudioSubDeviceUIDKey: outputUID
                ]],
                kAudioAggregateDeviceTapListKey: [[
                    kAudioSubTapUIDKey: description.uuid.uuidString,
                    kAudioSubTapDriftCompensationKey: true
                ]]
            ]

            var createdAggregate = AudioDeviceID(kAudioObjectUnknown)
            let aggregateStatus = AudioHardwareCreateAggregateDevice(
                aggregateDescription as CFDictionary,
                &createdAggregate
            )
            guard aggregateStatus == noErr else {
                throw TapFailure("Could not create tap aggregate device: \(statusDescription(aggregateStatus))")
            }
            aggregateDeviceID = createdAggregate

            // 実地バグ: kAudioTapPropertyFormatの申告レート(例:48k)と、集約デバイスが
            // 実際に配送するレート(例:16k)が一致しないことがある。申告を信じると
            // 音声が数倍速に潰れ、whisperが定型句を幻覚する。必ず実効レートを読む
            var effectiveRate = format.mSampleRate
            var rateAddress = propertyAddress(kAudioDevicePropertyNominalSampleRate)
            var nominal = Float64(0)
            var rateSize = UInt32(MemoryLayout<Float64>.size)
            if AudioObjectGetPropertyData(aggregateDeviceID, &rateAddress, 0, nil, &rateSize, &nominal) == noErr,
               nominal > 0 {
                effectiveRate = nominal
            }
            FileHandle.standardError.write("{\"debug\":\"format\",\"tapRate\":\(format.mSampleRate),\"deviceRate\":\(effectiveRate),\"ch\":\(format.mChannelsPerFrame)}\n".data(using: .utf8)!)
            converter = PCMConverter(sourceSampleRate: effectiveRate) { [weak self] in
                DispatchQueue.main.async {
                    self?.shutdown(exitCode: 0)
                }
            }

            var createdIOProc: AudioDeviceIOProcID?
            let ioStatus = AudioDeviceCreateIOProcIDWithBlock(
                &createdIOProc,
                aggregateDeviceID,
                audioQueue
            ) { [weak self] _, inputData, _, _, _ in
                self?.consume(inputData)
            }
            guard ioStatus == noErr, let createdIOProc else {
                throw TapFailure("Could not create tap IOProc: \(statusDescription(ioStatus))")
            }
            ioProcID = createdIOProc

            let startStatus = AudioDeviceStart(aggregateDeviceID, createdIOProc)
            guard startStatus == noErr else {
                throw TapFailure("Could not start tap IOProc: \(statusDescription(startStatus))")
            }
        } catch {
            cleanup()
            throw error
        }
        installDefaultOutputListener()
    }

    /// S6-9改2: アグリゲートは起動時の既定出力に固定されるため、既定出力が変わったら
    /// (BTヘッドセット再接続等)終了コード3で自ら終わり、親プロセスの自動再起動で
    /// 新しいデバイスへ追従する(実地バグ: Shokz再接続後に相手の書き起こしが全滅)
    private func installDefaultOutputListener() {
        var address = propertyAddress(kAudioHardwarePropertyDefaultOutputDevice)
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            FileHandle.standardError.write(
                "{\"debug\":\"default-output-changed\",\"action\":\"exit-for-restart\"}\n".data(using: .utf8)!
            )
            DispatchQueue.main.async { self?.shutdown(exitCode: 3) }
        }
        let status = AudioObjectAddPropertyListenerBlock(
            AudioObjectID(kAudioObjectSystemObject),
            &address,
            DispatchQueue.main,
            block
        )
        if status == noErr { deviceListenerBlock = block }
    }

    func installLifecycleHandlers() {
        signal(SIGTERM, SIG_IGN)
        let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termination.setEventHandler { [weak self] in
            self?.shutdown(exitCode: 0)
        }
        termination.resume()
        signalSource = termination

        let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        input.setEventHandler { [weak self] in
            var byte: UInt8 = 0
            let count = Darwin.read(STDIN_FILENO, &byte, 1)
            if count == 0 {
                self?.shutdown(exitCode: 0)
            } else if count < 0, errno != EINTR, errno != EAGAIN {
                self?.shutdown(exitCode: 1)
            }
        }
        input.resume()
        stdinSource = input
    }

    func shutdown(exitCode: Int32) {
        guard !shuttingDown else { return }
        shuttingDown = true
        stdinSource?.cancel()
        signalSource?.cancel()
        cleanup()
        Darwin.exit(exitCode)
    }

    private func consume(_ inputData: UnsafePointer<AudioBufferList>) {
        let mutableList = UnsafeMutablePointer<AudioBufferList>(mutating: inputData)
        let buffers = UnsafeMutableAudioBufferListPointer(mutableList)
        var frameCount = Int.max
        var channelCount = 0

        for buffer in buffers where buffer.mData != nil && buffer.mNumberChannels > 0 {
            let channels = Int(buffer.mNumberChannels)
            frameCount = min(frameCount, Int(buffer.mDataByteSize) / (MemoryLayout<Float>.size * channels))
            channelCount += channels
        }
        guard frameCount != Int.max, frameCount > 0, channelCount > 0 else { return }

        var mono = [Float](repeating: 0, count: frameCount)
        for buffer in buffers {
            guard let data = buffer.mData, buffer.mNumberChannels > 0 else { continue }
            let channels = Int(buffer.mNumberChannels)
            let samples = data.assumingMemoryBound(to: Float.self)
            for frame in 0..<frameCount {
                let offset = frame * channels
                for channel in 0..<channels {
                    mono[frame] += samples[offset + channel]
                }
            }
        }
        let divisor = Float(channelCount)
        for index in mono.indices {
            mono[index] /= divisor
        }
        converter?.consume(mono)
    }

    private func cleanup() {
        if aggregateDeviceID != kAudioObjectUnknown, let ioProcID {
            _ = AudioDeviceStop(aggregateDeviceID, ioProcID)
            _ = AudioDeviceDestroyIOProcID(aggregateDeviceID, ioProcID)
            self.ioProcID = nil
        }
        if aggregateDeviceID != kAudioObjectUnknown {
            _ = AudioHardwareDestroyAggregateDevice(aggregateDeviceID)
            aggregateDeviceID = AudioDeviceID(kAudioObjectUnknown)
        }
        if tapID != kAudioObjectUnknown {
            _ = AudioHardwareDestroyProcessTap(tapID)
            tapID = AudioObjectID(kAudioObjectUnknown)
        }
    }
}

signal(SIGPIPE, SIG_IGN)

guard #available(macOS 14.2, *) else {
    emitStatus(["ok": false, "error": "macOS 14.2 or later is required for system audio capture"])
    exit(1)
}

do {
    let runner = TapRunner()
    try runner.start()
    runner.installLifecycleHandlers()
    emitStatus(["ok": true, "format": "pcm16-16k-mono"])
    dispatchMain()
} catch {
    emitStatus(["ok": false, "error": String(describing: error)])
    exit(1)
}
