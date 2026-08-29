import CoreAudio
import Foundation

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func stringProperty(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
    var value: CFString? = nil
    var property = address(selector)
    var size = UInt32(MemoryLayout<CFString?>.size)
    let status = withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(id, &property, 0, nil, &size, $0)
    }
    return status == noErr ? value as String? : nil
}

func device(_ uid: String) -> AudioDeviceID? {
    var property = address(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &property, 0, nil, &size) == noErr else { return nil }
    var devices = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &property, 0, nil, &size, &devices) == noErr else { return nil }
    return devices.first { stringProperty($0, kAudioDevicePropertyDeviceUID) == uid }
}

func emit(_ value: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: value)
    print(String(data: data, encoding: .utf8)!)
}

guard CommandLine.arguments.count == 2, let id = device(CommandLine.arguments[1]) else {
    emit(["ok": false, "error": "device not found"]); exit(1)
}
var nmws = address(AudioObjectPropertySelector(0x6e6d7773))
var size: UInt32 = 32
var bytes = [UInt8](repeating: 0, count: 32)
let status = bytes.withUnsafeMutableBytes {
    AudioObjectGetPropertyData(id, &nmws, 0, nil, &size, $0.baseAddress!)
}
guard status == noErr, size == 32 else {
    emit(["ok": false, "error": status == noErr ? "wrong byte size" : "OSStatus \(status)"]); exit(1)
}
emit(["ok": true, "bytesBase64": Data(bytes).base64EncodedString()])
