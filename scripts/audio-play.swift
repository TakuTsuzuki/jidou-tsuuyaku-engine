// 指定出力デバイスへWAVを再生するE2E/検証用ヘルパー(既定出力は変更しない)。
// V9: BlackHole 16chへ再生→ループバック入力をrendererマイクとして取り込む
// クローズドループ検証に使う。gainで静かなBTマイク相当の低レベル入力を模擬できる。
// usage: audio-play "<device name substring>" <wav path> [gain(0..1)]
import AVFoundation
import CoreAudio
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
        if st == noErr, let n = cf as String?, n.contains(contains) { return id }
    }
    return nil
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write("{\"ok\":false,\"error\":\"\(message)\"}\n".data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments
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
