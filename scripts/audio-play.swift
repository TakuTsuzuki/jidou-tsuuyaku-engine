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
import CryptoKit
import Darwin
import Foundation

// Replaced only in the native-helper build copy. Keeping the placeholder in
// this source makes its SHA-256 stable and lets preflight bind the distributed
// Mach-O back to these exact reviewed bytes.
private let compiledAudioPlaySourceSha256 = "__AUDIO_PLAY_SOURCE_SHA256__"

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

private func fourCC(_ value: String) -> AudioObjectPropertySelector {
    value.utf8.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
}

private func appendLE<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
}

private func readLE<T: FixedWidthInteger>(_ type: T.Type, from data: Data, at offset: Int) -> T {
    var value: T = 0
    let width = MemoryLayout<T>.size
    _ = withUnsafeMutableBytes(of: &value) { destination in
        data.copyBytes(to: destination, from: offset..<(offset + width))
    }
    return T(littleEndian: value)
}

private struct NinjaMicWriterToken {
    let clientId: UInt32
    let generation: UInt32
    let processId: Int32
}

private struct NinjaMicDescriptorIdentity {
    let token: NinjaMicWriterToken
    let helperGeneration: UInt64
    let routeSequence: UInt64
    let descriptorSequence: UInt64
}

private func getDeviceProperty(_ device: AudioDeviceID, selector: String, size: Int) throws -> Data {
    var property = devicePropertyAddress(fourCC(selector))
    var value: CFPropertyList?
    var byteCount = UInt32(MemoryLayout<CFPropertyList?>.size)
    let status = withUnsafeMutablePointer(to: &value) { pointer in
        AudioObjectGetPropertyData(device, &property, 0, nil, &byteCount, pointer)
    }
    guard status == noErr,
          byteCount == UInt32(MemoryLayout<CFPropertyList?>.size),
          let data = value as? Data,
          data.count == size else {
        throw DeviceResolutionError("\(selector) read failed: \(status)")
    }
    return data
}

private func setDeviceProperty(_ device: AudioDeviceID, selector: String, data: Data) throws {
    var property = devicePropertyAddress(fourCC(selector))
    var value: CFPropertyList? = data as CFData
    let status = withUnsafePointer(to: &value) { pointer in
        AudioObjectSetPropertyData(
            device,
            &property,
            0,
            nil,
            UInt32(MemoryLayout<CFPropertyList?>.size),
            pointer
        )
    }
    guard status == noErr else { throw DeviceResolutionError("\(selector) write failed: \(status)") }
}

private func currentNinjaMicWriterToken(_ device: AudioDeviceID) throws -> NinjaMicWriterToken {
    return try currentNinjaMicWriterDiagnostics(device).0
}

private func currentNinjaMicWriterDiagnostics(_ device: AudioDeviceID) throws -> (NinjaMicWriterToken, UInt64) {
    let data = try getDeviceProperty(device, selector: "nmws", size: 32)
    guard readLE(UInt32.self, from: data, at: 0) == 1,
          readLE(UInt32.self, from: data, at: 4) == 32,
          readLE(UInt32.self, from: data, at: 8) == 1 else {
        throw DeviceResolutionError("nmws writer is not owned")
    }
    let token = NinjaMicWriterToken(
        clientId: readLE(UInt32.self, from: data, at: 12),
        generation: readLE(UInt32.self, from: data, at: 16),
        processId: readLE(Int32.self, from: data, at: 20)
    )
    // Client ID zero is reserved for HAL host requests, never an app IO client.
    guard token.clientId != 0, token.generation != 0, token.processId == getpid() else {
        throw DeviceResolutionError("nmws writer token does not belong to this helper")
    }
    return (token, readLE(UInt64.self, from: data, at: 24))
}

private func validateNinjaMicPhysicalFormat(_ device: AudioDeviceID) throws {
    var property = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamFormat,
        mScope: kAudioDevicePropertyScopeOutput,
        mElement: kAudioObjectPropertyElementMain
    )
    var format = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    let status = AudioObjectGetPropertyData(device, &property, 0, nil, &size, &format)
    let requiredFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked
    guard status == noErr, size == UInt32(MemoryLayout<AudioStreamBasicDescription>.size),
          format.mSampleRate == 48_000, format.mFormatID == kAudioFormatLinearPCM,
          format.mChannelsPerFrame == 16, format.mBitsPerChannel == 32,
          format.mBytesPerFrame == 64, format.mFramesPerPacket == 1,
          format.mBytesPerPacket == 64,
          format.mFormatFlags & requiredFlags == requiredFlags,
          format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0,
          format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0 else {
        throw DeviceResolutionError("unsupported NinjaMic physical route format")
    }
}

private func descriptorBytes(
    identity: NinjaMicDescriptorIdentity,
    operation: UInt32,
    payloadByteCount: UInt64,
    payloadSha256: Data
) -> Data {
    var data = Data(capacity: 104)
    appendLE(UInt32(2), to: &data)
    appendLE(UInt32(104), to: &data)
    appendLE(identity.token.clientId, to: &data)
    appendLE(identity.token.generation, to: &data)
    appendLE(identity.token.processId, to: &data)
    appendLE(operation, to: &data)
    appendLE(identity.helperGeneration, to: &data)
    appendLE(identity.routeSequence, to: &data)
    appendLE(identity.descriptorSequence, to: &data)
    // Cursors are driver-owned snapshots. Callers must send zero in both phases.
    appendLE(UInt64(0), to: &data)
    appendLE(UInt64(0), to: &data)
    appendLE(payloadByteCount, to: &data)
    data.append(payloadSha256)
    return data
}

private func beginNinjaMicDescriptor(
    _ device: AudioDeviceID,
    helperGeneration: UInt64,
    routeSequence: UInt64,
    descriptorSequence: UInt64
) throws -> NinjaMicDescriptorIdentity {
    let identity = NinjaMicDescriptorIdentity(
        token: try currentNinjaMicWriterToken(device),
        helperGeneration: helperGeneration,
        routeSequence: routeSequence,
        descriptorSequence: descriptorSequence
    )
    try setDeviceProperty(device, selector: "nmwd", data: descriptorBytes(
        identity: identity, operation: 1, payloadByteCount: 0, payloadSha256: Data(repeating: 0, count: 32)
    ))
    return identity
}

private func finalizeNinjaMicDescriptor(
    _ device: AudioDeviceID,
    identity: NinjaMicDescriptorIdentity,
    payloadByteCount: UInt64,
    payloadSha256: Data
) throws -> Data {
    guard payloadByteCount > 0, payloadSha256.count == 32,
          payloadSha256.contains(where: { $0 != 0 }) else {
        throw DeviceResolutionError("empty nmwd finalize evidence")
    }
    try setDeviceProperty(device, selector: "nmwd", data: descriptorBytes(
        identity: identity, operation: 2,
        payloadByteCount: payloadByteCount, payloadSha256: payloadSha256
    ))
    return try getDeviceProperty(device, selector: "nmwr", size: 112)
}

final class PayloadEvidence {
    private let lock = NSLock()
    private var hasher = SHA256()
    private var byteCount: UInt64 = 0
    private var terminal: (UInt64, Data)?

    func update(_ data: Data) {
        lock.lock()
        defer { lock.unlock() }
        guard terminal == nil else { return }
        hasher.update(data: data)
        byteCount += UInt64(data.count)
    }

    func finish() {
        lock.lock()
        defer { lock.unlock() }
        guard terminal == nil else { return }
        terminal = (byteCount, Data(hasher.finalize()))
    }

    func snapshot() -> (UInt64, Data)? {
        lock.lock()
        defer { lock.unlock() }
        return terminal
    }
}

private let fixedDescriptorBytes = 32_928
private let fixedDescriptorHeaderBytes = 160
private let fixedAckBytes = 168

private struct FixedDescriptor {
    let kind: UInt16
    let helperGeneration: UInt64
    let descriptorSequence: UInt64
    let routeSequence: UInt64
    let fullWriterToken: UInt64
    let creditIndex: UInt16
    let samples: [Float]
    let payloadBytes: Data
    let payloadHash: Data
}

private func replaceBytes<T: FixedWidthInteger>(_ value: T, in data: inout Data, at offset: Int) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { source in data.replaceSubrange(offset..<(offset + source.count), with: source) }
}

private func sha256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }

private func readExactly(_ fd: Int32, count: Int) throws -> Data? {
    var result = Data(count: count)
    var offset = 0
    while offset < count {
        let amount = result.withUnsafeMutableBytes { bytes in
            read(fd, bytes.baseAddress!.advanced(by: offset), count - offset)
        }
        if amount == 0 {
            if offset == 0 { return nil }
            throw DeviceResolutionError("partial fixed descriptor EOF")
        }
        if amount < 0 {
            if errno == EINTR || errno == EAGAIN { continue }
            throw DeviceResolutionError("fixed descriptor read failed")
        }
        offset += amount
    }
    return result
}

private func writeExactly(_ fd: Int32, data: Data) throws {
    var offset = 0
    while offset < data.count {
        let amount = data.withUnsafeBytes { bytes in
            write(fd, bytes.baseAddress!.advanced(by: offset), data.count - offset)
        }
        if amount == 0 { throw DeviceResolutionError("fixed ACK zero write") }
        if amount < 0 {
            if errno == EINTR || errno == EAGAIN { continue }
            throw DeviceResolutionError("fixed ACK write failed")
        }
        offset += amount
    }
}

private func parseFixedDescriptor(_ bytes: Data) throws -> FixedDescriptor {
    guard bytes.count == fixedDescriptorBytes,
          String(data: bytes.subdata(in: 0..<4), encoding: .ascii) == "NMRD",
          readLE(UInt16.self, from: bytes, at: 4) == 1,
          readLE(UInt32.self, from: bytes, at: 8) == UInt32(fixedDescriptorBytes),
          readLE(UInt32.self, from: bytes, at: 12) == UInt32(fixedDescriptorHeaderBytes),
          !bytes[144..<160].contains(where: { $0 != 0 }) else {
        throw DeviceResolutionError("invalid fixed descriptor structure")
    }
    var digestInput = bytes
    digestInput.replaceSubrange(112..<144, with: Data(repeating: 0, count: 32))
    guard sha256(digestInput) == bytes.subdata(in: 112..<144) else {
        throw DeviceResolutionError("invalid fixed descriptor hash")
    }
    let kind = readLE(UInt16.self, from: bytes, at: 6)
    let helperGeneration = readLE(UInt64.self, from: bytes, at: 16)
    let descriptorSequence = readLE(UInt64.self, from: bytes, at: 24)
    let routeSequence = readLE(UInt64.self, from: bytes, at: 32)
    let token = readLE(UInt64.self, from: bytes, at: 40)
    let credit = readLE(UInt16.self, from: bytes, at: 48)
    guard (1...3).contains(kind), helperGeneration > 0, helperGeneration < UInt64.max,
          descriptorSequence > 0, descriptorSequence < UInt64.max,
          routeSequence > 0, routeSequence < UInt64.max else {
        throw DeviceResolutionError("invalid fixed descriptor identity")
    }
    if kind != 2 {
        let controlShape: Bool
        if kind == 1 {
            controlShape = token == 0 && readLE(UInt16.self, from: bytes, at: 50) == 0 &&
                readLE(UInt16.self, from: bytes, at: 52) == 16 &&
                readLE(UInt16.self, from: bytes, at: 54) == 2 &&
                readLE(UInt32.self, from: bytes, at: 56) == 0 &&
                readLE(UInt32.self, from: bytes, at: 60) == 48_000 &&
                bytes[64..<112].allSatisfy({ $0 == 0 })
        } else {
            controlShape = token > 0 && bytes[50..<112].allSatisfy({ $0 == 0 })
        }
        guard credit == 0xffff, controlShape,
              bytes[160..<fixedDescriptorBytes].allSatisfy({ $0 == 0 }) else {
            throw DeviceResolutionError("invalid fixed control descriptor")
        }
        return FixedDescriptor(kind: kind, helperGeneration: helperGeneration,
                               descriptorSequence: descriptorSequence, routeSequence: routeSequence,
                               fullWriterToken: token, creditIndex: credit, samples: [],
                               payloadBytes: Data(),
                               payloadHash: Data(repeating: 0, count: 32))
    }
    let count = Int(readLE(UInt32.self, from: bytes, at: 64))
    let payloadBytes = Int(readLE(UInt32.self, from: bytes, at: 72))
    guard token > 0, credit < 5, readLE(UInt16.self, from: bytes, at: 50) == 1,
          readLE(UInt16.self, from: bytes, at: 52) == 1,
          readLE(UInt16.self, from: bytes, at: 54) == 2,
          readLE(UInt32.self, from: bytes, at: 56) == 48_000,
          readLE(UInt32.self, from: bytes, at: 60) == 48_000,
          count >= 1, count <= 512, readLE(UInt32.self, from: bytes, at: 68) == 512,
          payloadBytes == count * 4,
          bytes[(fixedDescriptorHeaderBytes + payloadBytes)..<fixedDescriptorBytes].allSatisfy({ $0 == 0 }) else {
        throw DeviceResolutionError("invalid fixed DATA descriptor")
    }
    let payload = bytes.subdata(in: fixedDescriptorHeaderBytes..<(fixedDescriptorHeaderBytes + payloadBytes))
    let expectedPayloadHash = bytes.subdata(in: 80..<112)
    guard sha256(payload) == expectedPayloadHash else { throw DeviceResolutionError("invalid fixed DATA hash") }
    var samples = [Float]()
    samples.reserveCapacity(count)
    for index in 0..<count {
        let bits = readLE(UInt32.self, from: payload, at: index * 4)
        let sample = Float(bitPattern: bits)
        guard sample.isFinite else { throw DeviceResolutionError("nonfinite fixed DATA sample") }
        samples.append(sample == 0 ? 0 : sample)
    }
    return FixedDescriptor(kind: kind, helperGeneration: helperGeneration,
                           descriptorSequence: descriptorSequence, routeSequence: routeSequence,
                           fullWriterToken: token, creditIndex: credit, samples: samples,
                           payloadBytes: payload,
                           payloadHash: expectedPayloadHash)
}

private func fixedAck(
    kind: UInt16, status: UInt32, error: UInt16, descriptor: FixedDescriptor,
    token: UInt64, sourceFrames: UInt32 = 0, submittedFrames: UInt32 = 0,
    startCursor: UInt64 = 0, endCursor: UInt64 = 0,
    observedCounter: UInt64 = 0
) -> Data {
    var data = Data(repeating: 0, count: fixedAckBytes)
    data.replaceSubrange(0..<4, with: Data("NMAK".utf8))
    replaceBytes(UInt16(1), in: &data, at: 4)
    replaceBytes(kind, in: &data, at: 6)
    replaceBytes(UInt32(fixedAckBytes), in: &data, at: 8)
    replaceBytes(status, in: &data, at: 12)
    replaceBytes(descriptor.helperGeneration, in: &data, at: 16)
    replaceBytes(descriptor.descriptorSequence, in: &data, at: 24)
    replaceBytes(descriptor.routeSequence, in: &data, at: 32)
    replaceBytes(token, in: &data, at: 40)
    replaceBytes(descriptor.kind == 2 ? descriptor.creditIndex : UInt16(0xffff), in: &data, at: 48)
    replaceBytes(error, in: &data, at: 50)
    if kind != 4 {
        replaceBytes(UInt16(16), in: &data, at: 52)
        replaceBytes(UInt16(2), in: &data, at: 54)
        replaceBytes(UInt32(48_000), in: &data, at: 56)
    }
    replaceBytes(sourceFrames, in: &data, at: 60)
    replaceBytes(sourceFrames, in: &data, at: 64)
    replaceBytes(submittedFrames, in: &data, at: 68)
    replaceBytes(startCursor, in: &data, at: 72)
    replaceBytes(endCursor, in: &data, at: 80)
    if descriptor.kind == 2 { data.replaceSubrange(88..<120, with: descriptor.payloadHash) }
    replaceBytes(observedCounter, in: &data, at: 152)
    data.replaceSubrange(120..<152, with: sha256(data))
    return data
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

/** Preallocated lock-free scalar used by the single producer/single callback route. */
final class AtomicInt64 {
    private let storage: UnsafeMutablePointer<Int64>
    init(_ value: Int64 = 0) {
        storage = .allocate(capacity: 1)
        storage.initialize(to: value)
    }
    deinit { storage.deinitialize(count: 1); storage.deallocate() }
    @inline(__always) func load() -> Int64 { OSAtomicAdd64Barrier(0, storage) }
    @inline(__always) func store(_ value: Int64) {
        while true {
            let current = load()
            if OSAtomicCompareAndSwap64Barrier(current, value, storage) { return }
        }
    }
    @inline(__always) func compareExchange(expected: Int64, desired: Int64) -> Bool {
        OSAtomicCompareAndSwap64Barrier(expected, desired, storage)
    }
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
    private var ring: [Float]
    private let capacity: Int
    private let channels: Int
    private let readCursor = AtomicInt64()
    private let writeCursor = AtomicInt64()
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
    private let playedFramesValue = AtomicInt64()
    private let underrunsValue = AtomicInt64()
    private let rebuffersValue = AtomicInt64()
    private let playingValue = AtomicInt64()
    private let endingValue = AtomicInt64()
    private let drainedValue = AtomicInt64()
    private let deviceTimelineValue = AtomicInt64()

    init(capacity: Int, channels: Int, preroll: Int, rePreroll: Int, rebufferAfter: Int, declickRamp: Int, activityHangover: Int) {
        self.capacity = max(1, capacity)
        self.channels = max(1, channels)
        self.ring = [Float](repeating: 0, count: self.capacity * self.channels)
        self.preroll = max(0, preroll)
        self.rePreroll = max(0, rePreroll)
        self.rebufferAfter = max(1, rebufferAfter)
        self.declickRamp = max(0, declickRamp)
        self.activityHangover = max(1, activityHangover)
        self.started = preroll == 0
        self.currentPreroll = preroll
    }

    func push(_ samples: [Float]) -> Bool {
        if endingValue.load() != 0 { return false }
        let read = readCursor.load()
        let write = writeCursor.load()
        let used = write - read
        guard used >= 0, used <= Int64(capacity), samples.count <= capacity - Int(used) else { return false }
        for (offset, sample) in samples.enumerated() {
            let frame = ((Int(write) + offset) % capacity) * channels
            for channel in 0..<channels { ring[frame + channel] = sample }
        }
        OSMemoryBarrier()
        writeCursor.store(write + Int64(samples.count))
        return true
    }

    /** stdin EOF: 残量を再生しきって終わる(プリロール未満の短い最終フレーズも捨てない) */
    func end() {
        endingValue.store(1)
        let size = writeCursor.load() - readCursor.load()
        if size > 0 { started = true }
        if size == 0 { drainedValue.store(1) }
    }

    func snapshot() -> (playedFrames: Int, playing: Bool, underruns: Int, rebuffers: Int, drained: Bool, deviceTimeline: Int) {
        return (Int(playedFramesValue.load()), playingValue.load() != 0,
                Int(underrunsValue.load()), Int(rebuffersValue.load()), drainedValue.load() != 0,
                Int(deviceTimelineValue.load()))
    }

    /** レンダーコールバック: frameCountぶんを埋める(不足は無音パディング) */
    func pull(into buffers: UnsafeMutableAudioBufferListPointer, frameCount: Int) {
        let renderChannels = min(channels, buffers.count)
        for channel in 0..<renderChannels {
            guard let raw = buffers[channel].mData else { continue }
            let output = raw.assumingMemoryBound(to: Float.self)
            for i in 0..<frameCount { output[i] = 0 }
        }
        deviceTimelineValue.store(deviceTimelineValue.load() + Int64(frameCount))
        let read = readCursor.load()
        let write = writeCursor.load()
        let available = max(0, min(Int64(capacity), write - read))
        if !started {
            if Int(available) < currentPreroll { return }
            started = true
            emptyRun = 0
        }
        let emptyRunAtEntry = emptyRun
        let readable = min(frameCount, Int(available))
        for channel in 0..<renderChannels {
            guard let raw = buffers[channel].mData else { continue }
            let output = raw.assumingMemoryBound(to: Float.self)
            for i in 0..<readable {
                output[i] = ring[(((Int(read) + i) % capacity) * channels) + channel]
            }
        }
        OSMemoryBarrier()
        readCursor.store(read + Int64(readable))
        playedFramesValue.store(playedFramesValue.load() + Int64(readable))
        if declickRamp > 0, readable > 0 {
            for channel in 0..<renderChannels {
                guard let raw = buffers[channel].mData else { continue }
                let output = raw.assumingMemoryBound(to: Float.self)
                if emptyRunAtEntry > 0 || pendingFadeIn {
                    let rampIn = min(readable, declickRamp)
                    for k in 0..<rampIn { output[k] *= Float(k + 1) / Float(rampIn) }
                }
                if readable < frameCount {
                    let rampOut = min(readable, declickRamp)
                    for k in 0..<rampOut {
                        output[readable - rampOut + k] *= Float(rampOut - 1 - k) / Float(rampOut)
                    }
                }
            }
            pendingFadeIn = false
        }
        if endingValue.load() == 0 {
            if readable > 0, emptyRun > 0 {
                underrunsValue.store(underrunsValue.load() + 1)
                emptyRun = 0
            }
            if readable < frameCount {
                emptyRun += frameCount - readable
                if emptyRun >= rebufferAfter {
                    started = false
                    currentPreroll = rePreroll
                    rebuffersValue.store(rebuffersValue.load() + 1)
                    emptyRun = 0
                    pendingFadeIn = true
                }
            }
        }
        // アクティビティ(S15-3): 実出力→ON、hangover超の無出力→OFF
        if readable > 0 {
            inactiveRun = 0
            playingValue.store(1)
        } else if playingValue.load() != 0 {
            inactiveRun += frameCount
            if inactiveRun >= activityHangover { playingValue.store(0) }
        }
        if endingValue.load() != 0, writeCursor.load() == readCursor.load() { drainedValue.store(1) }
    }
}

private func runFixedDescriptorIngress(
    open: FixedDescriptor,
    state: StreamPlayerState,
    engine: AVAudioEngine,
    device: AudioDeviceID,
    validatedFullToken: AtomicInt64,
    fullToken: UInt64,
    descriptorIdentity: NinjaMicDescriptorIdentity
) {
    let ackQueue = DispatchQueue(label: "jp.jidotsuyaku.ninjamic.fixed-ack", qos: .userInitiated)
    var expectedSequence = open.descriptorSequence
    var nextStartCursor = UInt64(max(0, state.snapshot().deviceTimeline))
    var targetPlayedFrames = UInt64(0)
    let payloadEvidence = PayloadEvidence()
    DispatchQueue.global(qos: .userInteractive).async {
        do {
            while let bytes = try readExactly(STDIN_FILENO, count: fixedDescriptorBytes) {
                let descriptor = try parseFixedDescriptor(bytes)
                guard descriptor.helperGeneration == open.helperGeneration,
                      descriptor.routeSequence == open.routeSequence,
                      descriptor.descriptorSequence == expectedSequence + 1 else {
                    throw DeviceResolutionError("fixed descriptor generation/route/sequence mismatch")
                }
                expectedSequence = descriptor.descriptorSequence
                if descriptor.kind == 2 {
                    guard descriptor.fullWriterToken == fullToken else {
                        throw DeviceResolutionError("fixed DATA writer token mismatch")
                    }
                    payloadEvidence.update(descriptor.payloadBytes)
                    let snapshot = state.snapshot()
                    let start = max(nextStartCursor, UInt64(max(0, snapshot.deviceTimeline)))
                    let end = start + UInt64(descriptor.samples.count)
                    guard end >= start, state.push(descriptor.samples) else {
                        let rejected = fixedAck(kind: 2, status: 4, error: 7, descriptor: descriptor,
                                                token: fullToken)
                        try writeExactly(STDOUT_FILENO, data: rejected)
                        throw DeviceResolutionError("fixed DATA ring capacity exhausted")
                    }
                    nextStartCursor = end
                    targetPlayedFrames += UInt64(descriptor.samples.count)
                    let target = targetPlayedFrames
                    ackQueue.async {
                        let deadline = Date().addingTimeInterval(5.0)
                        while UInt64(max(0, state.snapshot().playedFrames)) < target, Date() < deadline {
                            usleep(1_000)
                        }
                        let submitted = UInt64(max(0, state.snapshot().playedFrames)) >= target
                        var observed: UInt64 = 0
                        if submitted, let diagnostics = try? currentNinjaMicWriterDiagnostics(device) {
                            let token = (UInt64(diagnostics.0.generation) << 32) | UInt64(diagnostics.0.clientId)
                            if token == fullToken, diagnostics.0.processId == getpid() { observed = diagnostics.1 }
                        }
                        let ack = fixedAck(
                            kind: 2, status: submitted ? 2 : 3, error: submitted ? 0 : 8,
                            descriptor: descriptor, token: fullToken,
                            sourceFrames: UInt32(descriptor.samples.count),
                            submittedFrames: submitted ? UInt32(descriptor.samples.count) : 0,
                            startCursor: start,
                            endCursor: submitted ? end : start,
                            observedCounter: submitted ? observed : 0
                        )
                        do { try writeExactly(STDOUT_FILENO, data: ack) }
                        catch { exit(1) }
                    }
                    continue
                }
                guard descriptor.kind == 3, descriptor.fullWriterToken == fullToken else {
                    throw DeviceResolutionError("unexpected fixed control descriptor")
                }
                state.end()
                ackQueue.async {
                    let deadline = Date().addingTimeInterval(5.0)
                    while !state.snapshot().drained, Date() < deadline { usleep(1_000) }
                    guard state.snapshot().drained else { exit(1) }
                    payloadEvidence.finish()
                    guard let (payloadByteCount, payloadSha256) = payloadEvidence.snapshot() else {
                        fail("fixed payload evidence was not finalized")
                    }
                    let receipt: Data
                    do {
                        receipt = try finalizeNinjaMicDescriptor(
                            device,
                            identity: descriptorIdentity,
                            payloadByteCount: payloadByteCount,
                            payloadSha256: payloadSha256
                        )
                    } catch {
                        fail("fixed NinjaMic descriptor FINALIZE failed: \(error)")
                    }
                    emitLine([
                        "event": "descriptor-begin",
                        "ownerClientId": readLE(UInt32.self, from: receipt, at: 8),
                        "ownerGeneration": readLE(UInt32.self, from: receipt, at: 12),
                        "ownerProcessId": readLE(Int32.self, from: receipt, at: 16),
                        "descriptorStartFrameCursor": String(readLE(UInt64.self, from: receipt, at: 48)),
                    ])
                    emitLine(["event": "write-receipt-v2", "bytesBase64": receipt.base64EncodedString()])
                    var observed: UInt64 = 0
                    if let diagnostics = try? currentNinjaMicWriterDiagnostics(device) {
                        let token = (UInt64(diagnostics.0.generation) << 32) | UInt64(diagnostics.0.clientId)
                        if token == fullToken, diagnostics.0.processId == getpid() { observed = diagnostics.1 }
                    }
                    validatedFullToken.store(0)
                    engine.stop()
                    let finalCursor = UInt64(max(0, state.snapshot().deviceTimeline))
                    let ack = fixedAck(kind: 3, status: 5, error: 0, descriptor: descriptor,
                                       token: fullToken, startCursor: finalCursor,
                                       endCursor: finalCursor, observedCounter: observed)
                    do { try writeExactly(STDOUT_FILENO, data: ack) }
                    catch { exit(1) }
                    emitLine(["event": "drained", "playedFrames": state.snapshot().playedFrames])
                    exit(0)
                }
                return
            }
            throw DeviceResolutionError("fixed descriptor EOF before DRAIN")
        } catch {
            validatedFullToken.store(0)
            engine.stop()
            emitLine(["ok": false, "error": String(describing: error)])
            exit(1)
        }
    }
}

private func receiveRawPcm(_ state: StreamPlayerState, inputFD: Int32 = STDIN_FILENO) {
    let readChunk = 9_600 // 200ms @24k
    var raw = Data(capacity: readChunk)
    var carry: UInt8? = nil
    while true {
        var buf = [UInt8](repeating: 0, count: readChunk)
        let n = read(inputFD, &buf, readChunk)
        if n <= 0 {
            if n < 0 {
                if errno == EINTR || errno == EAGAIN { continue }
                fail("raw PCM read failed: \(errno)")
            }
            if carry != nil { fail("odd PCM16 payload byte count") }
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
        // Pause only the stdin producer. The render callback stays lock/wait-free,
        // and the OS pipe propagates bounded backpressure to the sender.
        let deadline = clock_gettime_nsec_np(CLOCK_MONOTONIC) + 5_000_000_000
        while !state.push(samples) {
            if clock_gettime_nsec_np(CLOCK_MONOTONIC) >= deadline {
                fail("raw PCM backpressure: render did not consume the bounded ring")
            }
            usleep(1_000)
        }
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
    let prerollMs = msArg(4, 300)
    let rePrerollMs = msArg(5, prerollMs)
    let rebufferAfterMs = msArg(6, 250)
    let declickMs = msArg(7, 3)
    let activityHangoverMs = msArg(8, 150)
    guard let helperGeneration = optionValue("--helper-generation", in: args).flatMap(UInt64.init), helperGeneration > 0,
          let routeSequence = optionValue("--route-sequence", in: args).flatMap(UInt64.init), routeSequence > 0,
          let descriptorSequence = optionValue("--descriptor-sequence", in: args).flatMap(UInt64.init), descriptorSequence > 0 else {
        fail("nonzero helper/route/descriptor sequences are required")
    }
    let descriptorProtocol = args.contains("--descriptor-protocol-v1")
    if descriptorProtocol, ![16_000, 24_000, 48_000].contains(inputRate) {
        fail("fixed descriptor bridge supports only 16000/24000/48000 Hz sources")
    }

    let device: ResolvedAudioDevice
    do {
        device = try resolveDevice(name: args[2], uid: optionValue("--device-uid", in: args))
    } catch {
        fail(String(describing: error))
    }

    let fixedOpen: FixedDescriptor?
    if descriptorProtocol {
        do {
            guard let bytes = try readExactly(STDIN_FILENO, count: fixedDescriptorBytes) else {
                throw DeviceResolutionError("fixed OPEN descriptor missing")
            }
            let open = try parseFixedDescriptor(bytes)
            guard open.kind == 1, open.fullWriterToken == 0,
                  open.helperGeneration == helperGeneration,
                  open.routeSequence == routeSequence,
                  open.descriptorSequence == descriptorSequence else {
                throw DeviceResolutionError("fixed OPEN descriptor identity mismatch")
            }
            try validateNinjaMicPhysicalFormat(device.id)
            fixedOpen = open
        } catch {
            fail(String(describing: error))
        }
    } else {
        fixedOpen = nil
    }

    let renderRate = descriptorProtocol ? 48_000 : inputRate
    let renderChannels = descriptorProtocol ? 16 : 1
    let renderFrames = { (ms: Int) -> Int in max(0, ms * renderRate / 1000) }

    let state = StreamPlayerState(
        capacity: descriptorProtocol ? 16 * 512 : renderRate * 30,
        channels: renderChannels,
        preroll: renderFrames(prerollMs),
        rePreroll: renderFrames(rePrerollMs),
        rebufferAfter: renderFrames(rebufferAfterMs),
        declickRamp: renderFrames(declickMs),
        activityHangover: renderFrames(activityHangoverMs)
    )

    let engine = AVAudioEngine()
    var devId = device.id
    guard let outUnit = engine.outputNode.audioUnit,
          AudioUnitSetProperty(outUnit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &devId, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr
    else { fail("failed to bind output device") }

    // AVAudioFormat's channels-only initializer rejects >2 channels. The fixed
    // bridge needs all 16 discrete channels in order, without a speaker downmix.
    let layoutTag = renderChannels == 1 ? kAudioChannelLayoutTag_Mono
        : kAudioChannelLayoutTag_DiscreteInOrder | AVAudioChannelCount(renderChannels)
    guard let layout = AVAudioChannelLayout(layoutTag: layoutTag) else {
        fail("invalid input channel layout")
    }
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(renderRate),
                               interleaved: false, channelLayout: layout)
    let validatedFullToken = AtomicInt64()
    let zeroProbeObserved = AtomicInt64()
    let source = AVAudioSourceNode(format: format) { _, _, frameCount, audioBufferList -> OSStatus in
        let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
        if validatedFullToken.load() == 0 {
            for buffer in buffers {
                if let data = buffer.mData { memset(data, 0, Int(frameCount) * MemoryLayout<Float>.size) }
            }
            _ = zeroProbeObserved.compareExchange(expected: 0, desired: Int64(frameCount))
            return noErr
        }
        state.pull(into: buffers, frameCount: Int(frameCount))
        return noErr
    }
    engine.attach(source)
    engine.connect(source, to: engine.mainMixerNode, format: format)
    do {
        try engine.start()
    } catch {
        fail("engine start failed: \(error.localizedDescription)")
    }
    // AP-134: CoreAudio の構成変更(既定入力の切替=通訳開始・Bluetooth の再割当て・奪取の戻し等)で
    // AVAudioEngine は黙って停止する。止まったままだと訳文は出るのに音声が仮想マイクへ出ず、
    // 5 秒後に「render did not consume」で終了していた。出力機器を結び直して再開する。
    let restartLock = NSLock()
    let restartEngineIfStopped = { (cause: String) in
        restartLock.lock(); defer { restartLock.unlock() }
        if engine.isRunning { return }
        var rebindId = device.id
        if let unit = engine.outputNode.audioUnit {
            _ = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0,
                                     &rebindId, UInt32(MemoryLayout<AudioDeviceID>.size))
        }
        engine.prepare()
        do {
            try engine.start()
            emitLine(["event": "engine-restarted", "cause": cause])
        } catch {
            emitLine(["event": "engine-restart-failed", "cause": cause, "error": error.localizedDescription])
        }
    }
    let configObserver = NotificationCenter.default.addObserver(
        forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
    ) { _ in
        DispatchQueue.global(qos: .userInteractive).async { restartEngineIfStopped("configuration-change") }
    }
    _ = configObserver
    let descriptorIdentity: NinjaMicDescriptorIdentity?
    var fixedFullToken: UInt64?
    if descriptorProtocol {
        let probeDeadline = Date().addingTimeInterval(2.0)
        while zeroProbeObserved.load() == 0, Date() < probeDeadline { usleep(1_000) }
        guard zeroProbeObserved.load() > 0 else {
            engine.stop()
            fail("NinjaMic first callback zero-only probe was not observed")
        }
        let writerToken: NinjaMicWriterToken
        do {
            let identity = try beginNinjaMicDescriptor(
                device.id, helperGeneration: helperGeneration,
                routeSequence: routeSequence, descriptorSequence: descriptorSequence
            )
            descriptorIdentity = identity
            writerToken = identity.token
        } catch {
            engine.stop()
            fail("NinjaMic descriptor/token bootstrap failed: \(error)")
        }
        let token = (UInt64(writerToken.generation) << 32) | UInt64(writerToken.clientId)
        guard token > 0, writerToken.processId == getpid() else {
            engine.stop()
            fail("NinjaMic validated full token/PID mismatch")
        }
        validatedFullToken.store(Int64(bitPattern: token))
        if let open = fixedOpen {
            fixedFullToken = token
            let diagnostics = try? currentNinjaMicWriterDiagnostics(device.id)
            let cursor = UInt64(max(0, state.snapshot().deviceTimeline))
            let ack = fixedAck(kind: 1, status: 1, error: 0, descriptor: open, token: token,
                               startCursor: cursor, endCursor: cursor,
                               observedCounter: diagnostics?.1 ?? 0)
            do { try writeExactly(STDOUT_FILENO, data: ack) }
            catch { engine.stop(); fail("fixed ROUTE_READY ACK failed") }
        } else {
            emitLine([
                "event": "route-ready", "fullWriterToken": String(token),
                "zeroProbeFrames": zeroProbeObserved.load(), "ownerProcessId": writerToken.processId,
            ])
        }
    } else {
        descriptorIdentity = nil
        validatedFullToken.store(1)
    }
    emitLine([
        "ok": true, "device": device.name, "deviceUID": device.uid, "inputRate": inputRate,
        "sourceSha256": compiledAudioPlaySourceSha256,
    ])

    // SIGTERM = abort(即終了。graceful drainはstdin EOFで表現する)
    signal(SIGTERM) { _ in exit(0) }
    signal(SIGPIPE, SIG_IGN)

    if let open = fixedOpen, let token = fixedFullToken {
        guard let identity = descriptorIdentity else {
            engine.stop()
            fail("fixed NinjaMic nmwd BEGIN identity missing")
        }
        runFixedDescriptorIngress(open: open, state: state, engine: engine, device: device.id,
                                  validatedFullToken: validatedFullToken, fullToken: token,
                                  descriptorIdentity: identity)
    }

    // stdin読み取り(ブロッキング)。PCM16LE mono → Float32
    if !descriptorProtocol { DispatchQueue.global(qos: .userInteractive).async {
        receiveRawPcm(state)
    } }

    // 250ms周期のposition報告+drained検知(mainの再生位置イベント=S15-2/S18-1の駆動源)
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
    timer.schedule(deadline: .now() + .milliseconds(250), repeating: .milliseconds(250))
    timer.setEventHandler {
        // 構成変更の通知を取りこぼしても、停止したエンジンは次の周期で再開する(AP-134)
        if !engine.isRunning { restartEngineIfStopped("watchdog") }
        let s = state.snapshot()
        emitLine([
            "event": "position",
            "playedFrames": s.playedFrames,
            "playing": s.playing,
            "underruns": s.underruns,
            "rebuffers": s.rebuffers,
        ])
        if s.drained && !descriptorProtocol {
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
