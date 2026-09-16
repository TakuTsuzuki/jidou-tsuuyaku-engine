// 音声セットアップヘルパー(S6)。JSONを1行出力する。
//   audio-setup status
//   audio-setup serve-status  (stdin JSON {id:string}; fresh status per request)
//   audio-setup running <uid>
//   audio-setup input-readers <uid> [excludePid...]   (S6-14 v2: 入力側でIO中のプロセス)
//   audio-setup set-default-output <uid>
//   audio-setup set-default-input <uid>
//   audio-setup destroy-aggregate   (旧方式「自動通訳くん Output」の掃除)
// ビルド: swiftc -O scripts/audio-setup.swift -o vendor/bin/audio-setup
import CoreAudio
import Foundation

// build-native-audio-setup.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledAudioSetupSourceSha256 = "__AUDIO_SETUP_SOURCE_SHA256__"
private let audioSetupBehaviorMarker = "jido.native.audio-setup.lineage.v1"

// Cleanup aliases only. This helper no longer creates aggregate devices.
let LEGACY_AGG_UIDS = [
    "com.takutsuzuki.jido-tsuyaku.multi-output",
]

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
    return [
        "devices": devices,
        "defaultOutput": defOut,
        "defaultInput": defIn
    ]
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
