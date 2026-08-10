// 任意入力デバイスのRMSを100msごとにストリーム出力する常駐モニタ(途切れ調査用)。
// usage: audio-monitor "<device name substring>" [intervalMs]
// stdout: "<epochMs> <rms>" を1行ずつ。IOコールバック内では集計のみ(印字・I/O禁止)。
import AudioToolbox
import CoreAudio
import Foundation

func addr(_ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: kAudioObjectPropertyElementMain)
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

guard CommandLine.arguments.count > 1 else {
    FileHandle.standardError.write("usage: audio-monitor \"<device name substring>\" [intervalMs]\n".data(using: .utf8)!)
    exit(2)
}
let nameArg = CommandLine.arguments[1]
let intervalMs = Int(CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "100") ?? 100

guard let dev = deviceByName(nameArg) else {
    FileHandle.standardError.write("{\"ok\":false,\"error\":\"device not found: \(nameArg)\"}\n".data(using: .utf8)!)
    exit(1)
}
var rate = Float64(0)
var ra = addr(kAudioDevicePropertyNominalSampleRate)
var rs = UInt32(MemoryLayout<Float64>.size)
_ = AudioObjectGetPropertyData(dev, &ra, 0, nil, &rs, &rate)

var desc = AudioComponentDescription(componentType: kAudioUnitType_Output, componentSubType: kAudioUnitSubType_HALOutput, componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
let comp = AudioComponentFindNext(nil, &desc)!
var unit: AudioUnit? = nil
AudioComponentInstanceNew(comp, &unit)
var one: UInt32 = 1, zero: UInt32 = 0
AudioUnitSetProperty(unit!, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, &one, 4)
AudioUnitSetProperty(unit!, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Output, 0, &zero, 4)
var d = dev
AudioUnitSetProperty(unit!, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &d, UInt32(MemoryLayout<AudioDeviceID>.size))

var fmt = AudioStreamBasicDescription(mSampleRate: rate, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 4, mFramesPerPacket: 1, mBytesPerFrame: 4, mChannelsPerFrame: 1, mBitsPerChannel: 32, mReserved: 0)
AudioUnitSetProperty(unit!, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, &fmt, UInt32(MemoryLayout<AudioStreamBasicDescription>.size))

final class Acc {
    var unit: AudioUnit!
    let lock = NSLock()
    var sumSq = Double(0)
    var count = Int(0)
}
let acc = Acc(); acc.unit = unit!

var cb = AURenderCallbackStruct(inputProc: { (inRefCon, flags, ts, bus, frames, _) -> OSStatus in
    let c = Unmanaged<Acc>.fromOpaque(inRefCon).takeUnretainedValue()
    var abl = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 1, mDataByteSize: frames * 4, mData: nil))
    let st = AudioUnitRender(c.unit, flags, ts, 1, frames, &abl)
    if st == noErr, let data = abl.mBuffers.mData {
        let p = data.bindMemory(to: Float32.self, capacity: Int(frames))
        var s = Double(0)
        for i in 0..<Int(frames) { let v = Double(p[i]); s += v * v }
        c.lock.lock()
        c.sumSq += s
        c.count += Int(frames)
        c.lock.unlock()
    }
    return noErr
}, inputProcRefCon: UnsafeMutableRawPointer(Unmanaged.passUnretained(acc).toOpaque()))
AudioUnitSetProperty(unit!, kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 0, &cb, UInt32(MemoryLayout<AURenderCallbackStruct>.size))

AudioUnitInitialize(unit!)
AudioOutputUnitStart(unit!)
FileHandle.standardError.write("{\"ok\":true,\"device\":\"\(nameArg)\",\"rate\":\(rate)}\n".data(using: .utf8)!)

setbuf(stdout, nil)
while true {
    Thread.sleep(forTimeInterval: Double(intervalMs) / 1000.0)
    acc.lock.lock()
    let s = acc.sumSq, n = acc.count
    acc.sumSq = 0; acc.count = 0
    acc.lock.unlock()
    let rms = n > 0 ? (s / Double(n)).squareRoot() : 0
    let now = Int(Date().timeIntervalSince1970 * 1000)
    print("\(now) \(String(format: "%.5f", rms))")
}
