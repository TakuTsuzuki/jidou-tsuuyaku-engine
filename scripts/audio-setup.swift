// 音声セットアップヘルパー(S6)。JSONを1行出力する。
//   audio-setup status
//   audio-setup serve-status  (stdin JSON {id:string}; fresh status per request)
//   audio-setup running <uid>
//   audio-setup input-readers <uid> [excludePid...]   (S6-14 v2: 入力側でIO中のプロセス)
//   audio-setup capture-readers                       (S6-14 v3: 入力IO中の全プロセスと入力UID・出力IO・bundle)
//   audio-setup set-default-output <uid>
//   audio-setup set-default-input <uid>
//   audio-setup hold <restoreUID>  (NinjaMic 入力資格リースの保持)
//   audio-setup destroy-aggregate   (旧方式「自動通訳くん Output」の掃除)
// ビルド: swiftc -O scripts/audio-setup.swift -o vendor/bin/audio-setup
import CoreAudio
import Darwin
import Foundation
import Security

// build-native-audio-setup.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledAudioSetupSourceSha256 = "__AUDIO_SETUP_SOURCE_SHA256__"
private let audioSetupBehaviorMarker = "jido.native.audio-setup.lineage.v1"

// Cleanup aliases only. This helper no longer creates aggregate devices.
let LEGACY_AGG_UIDS = [
    "com.takutsuzuki.jido-tsuyaku.multi-output",
]

private let ninjaMicUID = "NinjaMic16ch_UID"
private let leaseSelector = AudioObjectPropertySelector(0x6e6d696c) // nmil
private let leaseBusy = OSStatus(bitPattern: 0x6e6d6c62) // nmlb

func propAddr(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func stringProp(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
    var cf: CFString? = nil
    var addr = propAddr(selector)
    var size = UInt32(MemoryLayout<CFString?>.size)
    let status = withUnsafeMutablePointer(to: &cf) { ptr in
        AudioObjectGetPropertyData(id, &addr, 0, nil, &size, ptr)
    }
    guard status == noErr, let s = cf else { return nil }
    return s as String
}

func allDevices() -> [AudioDeviceID] {
    var addr = propAddr(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
}

func streamCount(_ id: AudioDeviceID, _ scope: AudioObjectPropertyScope) -> Int {
    var addr = propAddr(kAudioDevicePropertyStreams, scope)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr else { return 0 }
    return Int(size) / MemoryLayout<AudioStreamID>.size
}

func deviceByUID(_ uid: String) -> AudioDeviceID? {
    allDevices().first { stringProp($0, kAudioDevicePropertyDeviceUID) == uid }
}

func getDefault(_ selector: AudioObjectPropertySelector) -> AudioDeviceID {
    var dev = AudioDeviceID(0)
    var addr = propAddr(selector)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    _ = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &dev)
    return dev
}

func setDefault(_ selector: AudioObjectPropertySelector, _ dev: AudioDeviceID) -> OSStatus {
    var d = dev
    var addr = propAddr(selector)
    return AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &d)
}

func uint32Prop(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
    var value: UInt32 = 0
    var addr = propAddr(selector)
    var size = UInt32(MemoryLayout<UInt32>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr else { return nil }
    return value
}

func uint32Prop(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> UInt32? {
    var value: UInt32 = 0
    var addr = propAddr(selector, scope)
    var size = UInt32(MemoryLayout<UInt32>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr else { return nil }
    return value
}

func appendLE<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
}

func leaseCommand(_ device: AudioDeviceID, command: UInt32, nonce: Data) -> OSStatus {
    var bytes = Data()
    appendLE(UInt32(1), to: &bytes)
    appendLE(command, to: &bytes)
    bytes.append(nonce)
    var addr = propAddr(leaseSelector)
    var value: CFPropertyList? = bytes as CFData
    return withUnsafePointer(to: &value) {
        AudioObjectSetPropertyData(device, &addr, 0, nil,
                                   UInt32(MemoryLayout<CFPropertyList?>.size), $0)
    }
}

func int32Prop(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> Int32? {
    var value: Int32 = 0
    var addr = propAddr(selector)
    var size = UInt32(MemoryLayout<Int32>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr else { return nil }
    return value
}

func objectListProp(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID] {
    var addr = propAddr(selector, scope)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
}

/// S6-14 v2: 指定デバイスを**入力**としてIO中のプロセスのPID一覧(macOS 14+ の AudioProcess object)。
/// device-wide の IsRunningSomewhere は自分の書き込み(出力側IO)でも真になるため、
/// 「会議アプリが仮想マイクを読んでいるか」の判定には使えない。
func inputReaders(of device: AudioDeviceID, excluding excluded: Set<Int32>) -> [Int32]? {
    guard #available(macOS 14.0, *) else { return nil }
    var readers: [Int32] = []
    for proc in objectListProp(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyProcessObjectList) {
        guard let pid = int32Prop(proc, kAudioProcessPropertyPID) else { continue }
        guard (uint32Prop(proc, kAudioProcessPropertyIsRunningInput) ?? 0) != 0 else { continue }
        // kAudioProcessPropertyDevices はスコープ付き(global は空)。入力として使っているデバイスだけを見る
        guard objectListProp(proc, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput).contains(device) else { continue }
        if excluded.contains(pid) { continue }
        readers.append(pid)
    }
    return readers
}

/// S6-14 v3 / AP-125: 入力 IO 中の全プロセス(自分の除外なし)。通訳経路の検証(生声が相手へ届かないこと)に使う。
/// 各プロセスについて、入力として使っているデバイス UID・出力 IO 中か・bundle ID を返す。
/// 判定(どれが会議アプリで、どれが漏れか)は TS の純関数が持つ。ここは観測だけ。
func captureReaders() -> [[String: Any]]? {
    guard #available(macOS 14.0, *) else { return nil }
    var rows: [[String: Any]] = []
    for proc in objectListProp(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyProcessObjectList) {
        guard let pid = int32Prop(proc, kAudioProcessPropertyPID) else { continue }
        guard (uint32Prop(proc, kAudioProcessPropertyIsRunningInput) ?? 0) != 0 else { continue }
        // kAudioProcessPropertyDevices はスコープ付き(global は空)。入力として使っているデバイスだけを見る
        let inputs = objectListProp(proc, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput)
            .compactMap { stringProp($0, kAudioDevicePropertyDeviceUID) }
        if inputs.isEmpty { continue }
        rows.append([
            "pid": pid,
            "bundleId": stringProp(proc, kAudioProcessPropertyBundleID) ?? "",
            "output": (uint32Prop(proc, kAudioProcessPropertyIsRunningOutput) ?? 0) != 0,
            "inputs": inputs
        ])
    }
    return rows
}

func isRunningSomewhere(_ id: AudioDeviceID) -> (OSStatus, Bool) {
    var running: UInt32 = 0
    var addr = propAddr(kAudioDevicePropertyDeviceIsRunningSomewhere)
    var size = UInt32(MemoryLayout<UInt32>.size)
    let status = AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &running)
    return (status, running != 0)
}

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let s = String(data: data, encoding: .utf8) {
        print(s)
    } else {
        print("{\"error\":\"json-encode-failed\"}")
    }
}

func statusJSON() -> [String: Any] {
    var devices: [[String: Any]] = []
    for id in allDevices() {
        guard let uid = stringProp(id, kAudioDevicePropertyDeviceUID) else { continue }
        let name = stringProp(id, kAudioObjectPropertyName) ?? uid
        devices.append([
            "uid": uid,
            "name": name,
            "inputs": streamCount(id, kAudioObjectPropertyScopeInput),
            "outputs": streamCount(id, kAudioObjectPropertyScopeOutput)
        ])
    }
    let defOut = stringProp(getDefault(kAudioHardwarePropertyDefaultOutputDevice), kAudioDevicePropertyDeviceUID) ?? ""
    let defIn = stringProp(getDefault(kAudioHardwarePropertyDefaultInputDevice), kAudioDevicePropertyDeviceUID) ?? ""
    let ninja = deviceByUID(ninjaMicUID)
    let eligibility = ninja.flatMap {
        uint32Prop($0, kAudioDevicePropertyDeviceCanBeDefaultDevice, kAudioObjectPropertyScopeInput)
    }
    return [
        "devices": devices,
        "defaultOutput": defOut,
        "defaultInput": defIn,
        "canBeDefaultInput": eligibility.map { $0 != 0 } ?? NSNull()
    ]
}

private enum HoldInput {
    case waiting
    case release
    case eof
}

/// 保持者の終端を 1 箇所に集約する。release の後は EOF 復元を行わない。
func finishHold(event: String, fields: [String: Any] = [:], code: Int32, device: AudioDeviceID,
                nonce: Data, releaseLease: Bool) -> Never {
    if releaseLease { _ = leaseCommand(device, command: 3, nonce: nonce) }
    var payload = fields
    payload["event"] = event
    emit(payload)
    fflush(stdout)
    exit(code)
}

func holdLease(restoreUID: String) -> Never {
    // stdout の読み手が消えても stdin EOF の cleanup を完遂する。
    signal(SIGPIPE, SIG_IGN)
    guard let ninja = deviceByUID(ninjaMicUID) else {
        emit(["event": "failed", "reason": "device-not-found"]); exit(2)
    }
    var leaseAddr = propAddr(leaseSelector)
    guard AudioObjectHasProperty(ninja, &leaseAddr) else {
        emit(["event": "unsupported"]); exit(2)
    }
    var nonce = Data(count: 16)
    let randomStatus = nonce.withUnsafeMutableBytes {
        SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!)
    }
    guard randomStatus == errSecSuccess else {
        emit(["event": "failed", "reason": "nonce"]); exit(2)
    }
    let acquired = leaseCommand(ninja, command: 1, nonce: nonce)
    if acquired == leaseBusy { emit(["event": "busy"]); exit(2) }
    guard acquired == noErr else {
        emit(["event": "failed", "reason": "lease-acquire"]); exit(2)
    }
    guard uint32Prop(ninja, kAudioDevicePropertyDeviceCanBeDefaultDevice,
                     kAudioObjectPropertyScopeInput) == 1 else {
        finishHold(event: "failed", fields: ["reason": "eligibility-readback"], code: 2,
                   device: ninja, nonce: nonce, releaseLease: true)
    }
    emit(["event": "held"])
    fflush(stdout)

    let lock = NSLock()
    let wake = DispatchSemaphore(value: 0)
    var input = HoldInput.waiting
    DispatchQueue.global(qos: .utility).async {
        let line = readLine()
        lock.lock()
        input = line == "release" ? .release : .eof
        lock.unlock()
        wake.signal()
    }

    while true {
        if wake.wait(timeout: .now() + 2) == .timedOut {
            guard leaseCommand(ninja, command: 2, nonce: nonce) == noErr else {
                finishHold(event: "lost", code: 3, device: ninja, nonce: nonce, releaseLease: false)
            }
            continue
        }
        lock.lock(); let action = input; lock.unlock()
        if case .release = action {
            finishHold(event: "released", code: 0, device: ninja, nonce: nonce, releaseLease: true)
        }

        // EOF 復元。CoreAudio の同期呼び出しは中断できないので、別スレッドで実行し 5 s で見切る
        // (Astra P2-9: 「5 s 上限」は前後で時計を見るだけでは保証にならない)。見切った場合も
        // リースは返して終わる(資格 0 → 次回起動の journal 回収へ委ねる)。
        let outcome = DispatchSemaphore(value: 0)
        var restoreEvent: (event: String, fields: [String: Any]) = ("restore-skipped", ["reason": "restore-timeout"])
        let restoreLock = NSLock()
        DispatchQueue.global(qos: .userInitiated).async {
            let result: (String, [String: Any])
            let current = getDefault(kAudioHardwarePropertyDefaultInputDevice)
            if stringProp(current, kAudioDevicePropertyDeviceUID) != ninjaMicUID {
                result = ("restore-skipped", ["reason": "not-ninja"])
            } else if let restore = deviceByUID(restoreUID) {
                if streamCount(restore, kAudioObjectPropertyScopeInput) <= 0 {
                    result = ("restore-skipped", ["reason": "restore-not-input"])
                } else if setDefault(kAudioHardwarePropertyDefaultInputDevice, restore) == noErr,
                          stringProp(getDefault(kAudioHardwarePropertyDefaultInputDevice),
                                     kAudioDevicePropertyDeviceUID) == restoreUID {
                    result = ("restored", ["input": restoreUID])
                } else {
                    result = ("restore-skipped", ["reason": "restore-failed"])
                }
            } else {
                result = ("restore-skipped", ["reason": "restore-missing"])
            }
            restoreLock.lock(); restoreEvent = result; restoreLock.unlock()
            outcome.signal()
        }
        _ = outcome.wait(timeout: .now() + 5)
        restoreLock.lock(); let final = restoreEvent; restoreLock.unlock()
        finishHold(event: final.event, fields: final.fields, code: 0,
                   device: ninja, nonce: nonce, releaseLease: true)
    }
}

func serveStatus() {
    while let line = readLine() {
        guard let data = line.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = request["id"] as? String, !id.isEmpty else {
            emit(["error": "invalid status request"])
            fflush(stdout)
            exit(1)
        }
        emit(["id": id, "status": statusJSON()])
        fflush(stdout)
    }
}

let args = CommandLine.arguments
let cmd = args.count > 1 ? args[1] : "status"

switch cmd {
case "source-sha256":
    print("\(compiledAudioSetupSourceSha256) \(audioSetupBehaviorMarker)")

case "status":
    emit(statusJSON())

case "serve-status":
    // HAL system notifications use the main run loop; stdin must not block it.
    RunLoop.main.add(Port(), forMode: .default)
    DispatchQueue.global(qos: .utility).async {
        serveStatus()
        exit(0)
    }
    RunLoop.main.run()

case "running":
    guard args.count > 2, let dev = deviceByUID(args[2]) else {
        emit(["ok": false, "error": "device not found"]); exit(1)
    }
    let (status, running) = isRunningSomewhere(dev)
    if status == noErr {
        emit(["ok": true, "running": running])
    } else {
        emit(["ok": false, "error": "OSStatus \(status)"])
        exit(1)
    }

case "input-readers":
    guard args.count > 2, let dev = deviceByUID(args[2]) else {
        emit(["ok": false, "error": "device not found"]); exit(1)
    }
    let excluded = Set(args.dropFirst(3).compactMap { Int32($0) })
    if let readers = inputReaders(of: dev, excluding: excluded) {
        emit(["ok": true, "readers": readers.count, "pids": readers])
    } else {
        emit(["ok": false, "error": "process objects unavailable"])
        exit(1)
    }

case "capture-readers":
    if let readers = captureReaders() {
        emit(["ok": true, "readers": readers])
    } else {
        emit(["ok": false, "error": "process objects unavailable"])
        exit(1)
    }

case "hold":
    guard args.count > 2 else { emit(["event": "failed", "reason": "restore-uid-required"]); exit(2) }
    holdLease(restoreUID: args[2])

case "destroy-aggregate":
    var destroyed = false
    for uid in LEGACY_AGG_UIDS {
        if let existing = deviceByUID(uid) {
            let status = AudioHardwareDestroyAggregateDevice(existing)
            if status != noErr {
                emit(["ok": false, "error": "OSStatus \(status)", "uid": uid])
                exit(1)
            }
            destroyed = true
        }
    }
    emit(["ok": true, "destroyed": destroyed])

case "set-default-output", "set-default-input":
    guard args.count > 2, let dev = deviceByUID(args[2]) else {
        emit(["ok": false, "error": "device not found"]); exit(1)
    }
    let selector = cmd == "set-default-output"
        ? kAudioHardwarePropertyDefaultOutputDevice
        : kAudioHardwarePropertyDefaultInputDevice
    let status = setDefault(selector, dev)
    emit(["ok": status == noErr, "error": status == noErr ? NSNull() : "OSStatus \(status)"])
    if status != noErr { exit(1) }

default:
    emit(["ok": false, "error": "unknown command \(cmd)"])
    exit(1)
}
