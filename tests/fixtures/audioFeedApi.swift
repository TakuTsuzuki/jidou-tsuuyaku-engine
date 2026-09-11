// Native API substitutes for the production audio-feed executable. No device is opened.
import AudioToolbox
import CoreAudio
import Foundation

let fixtureFailure = ProcessInfo.processInfo.environment["FEED_FIXTURE_FAIL"] ?? ""
let fixtureOutputStreams = Int(ProcessInfo.processInfo.environment["FEED_FIXTURE_OUTPUT_STREAMS"] ?? "1")!
var fixtureCallback: AURenderCallbackStruct?
let fixtureSamples = UnsafeMutablePointer<Float>.allocate(capacity: 4)
for (index, value) in [Float(0.25), -0.25, 0.5, -0.5].enumerated() {
    fixtureSamples.advanced(by: index).initialize(to: value)
}

func fixtureCall(_ operation: String, _ details: [String: Any] = [:]) -> OSStatus {
    let data = try! JSONSerialization.data(withJSONObject: details.merging(["fixtureCall": operation]) { _, value in value })
    FileHandle.standardError.write(data + Data([10]))
    return fixtureFailure.split(separator: ",").contains(Substring(operation)) ? -666 : noErr
}

func fixtureAudioObjectGetPropertyDataSize(_ id: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>, _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>) -> OSStatus {
    switch address.pointee.mSelector {
    case kAudioHardwarePropertyDevices:
        size.pointee = UInt32(MemoryLayout<AudioDeviceID>.size)
        return fixtureCall("list-size")
    case kAudioDevicePropertyStreams:
        precondition(address.pointee.mScope == kAudioObjectPropertyScopeOutput)
        size.pointee = UInt32(fixtureOutputStreams * MemoryLayout<AudioStreamID>.size)
        return fixtureCall("output-streams")
    default: fatalError("Unstubbed property size")
    }
}

func fixtureAudioObjectGetPropertyData(_ id: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>, _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>, _ data: UnsafeMutableRawPointer) -> OSStatus {
    switch address.pointee.mSelector {
    case kAudioHardwarePropertyDevices:
        data.assumingMemoryBound(to: AudioDeviceID.self).pointee = 77
        return fixtureCall("list-devices")
    case kAudioObjectPropertyName:
        data.assumingMemoryBound(to: CFString?.self).pointee = "Synthetic \"Input\"" as CFString
        return fixtureCall("device-name")
    case kAudioDevicePropertyDeviceUID:
        data.assumingMemoryBound(to: CFString?.self).pointee = "fixture-input-only" as CFString
        return fixtureCall("device-uid")
    case kAudioDevicePropertyNominalSampleRate:
        data.assumingMemoryBound(to: Float64.self).pointee = 48000
        return fixtureCall("sample-rate")
    default: fatalError("Unstubbed device property")
    }
}

func fixtureAudioComponentFindNext(_ component: AudioComponent?, _ description: UnsafePointer<AudioComponentDescription>) -> AudioComponent? {
    let subtype = description.pointee.componentSubType
    precondition(subtype == kAudioUnitSubType_HALOutput || subtype == kAudioUnitSubType_VoiceProcessingIO)
    return fixtureCall("find-component", ["kind": subtype == kAudioUnitSubType_HALOutput ? "raw" : "vpio"]) == noErr ? OpaquePointer(bitPattern: 1) : nil
}

func fixtureAudioComponentInstanceNew(_ component: AudioComponent, _ instance: UnsafeMutablePointer<AudioUnit?>) -> OSStatus {
    let status = fixtureCall("create-unit")
    if status == noErr { instance.pointee = AudioUnit(bitPattern: 2) }
    return status
}

func fixtureAudioUnitSetProperty(_ unit: AudioUnit, _ property: AudioUnitPropertyID, _ scope: AudioUnitScope, _ element: AudioUnitElement, _ data: UnsafeRawPointer, _ size: UInt32) -> OSStatus {
    switch property {
    case kAudioOutputUnitProperty_EnableIO:
        let input = scope == kAudioUnitScope_Input
        precondition(scope == kAudioUnitScope_Input || scope == kAudioUnitScope_Output)
        precondition(element == (input ? 1 : 0))
        precondition(size == MemoryLayout<UInt32>.size)
        return fixtureCall(input ? "enable-input" : "disable-output", ["value": data.assumingMemoryBound(to: UInt32.self).pointee])
    case kAudioOutputUnitProperty_CurrentDevice:
        precondition(scope == kAudioUnitScope_Global && element == 0)
        precondition(data.assumingMemoryBound(to: AudioDeviceID.self).pointee == 77)
        return fixtureCall("set-device")
    case kAUVoiceIOProperty_VoiceProcessingEnableAGC:
        precondition(scope == kAudioUnitScope_Global && element == 1)
        precondition(data.assumingMemoryBound(to: UInt32.self).pointee == 0)
        return fixtureCall("disable-agc")
    case kAudioUnitProperty_StreamFormat:
        precondition(scope == kAudioUnitScope_Output && element == 1)
        let format = data.assumingMemoryBound(to: AudioStreamBasicDescription.self).pointee
        precondition(format.mSampleRate == 48000 && format.mChannelsPerFrame == 1 && format.mBitsPerChannel == 32)
        return fixtureCall("set-format")
    case kAudioOutputUnitProperty_SetInputCallback:
        precondition(scope == kAudioUnitScope_Global && element == 0)
        fixtureCallback = data.assumingMemoryBound(to: AURenderCallbackStruct.self).pointee
        return fixtureCall("set-callback")
    default: fatalError("Unstubbed unit property")
    }
}

func fixtureAudioUnitInitialize(_ unit: AudioUnit) -> OSStatus { fixtureCall("initialize") }

func fixtureAudioOutputUnitStart(_ unit: AudioUnit) -> OSStatus {
    let status = fixtureCall("start")
    guard status == noErr else { return status }
    // The production callback copies these synthetic samples synchronously.
    var flags: AudioUnitRenderActionFlags = []
    var timestamp = AudioTimeStamp()
    let callback = fixtureCallback!
    _ = callback.inputProc!(callback.inputProcRefCon!, &flags, &timestamp, 1, 4, nil)
    DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(100)) { kill(getpid(), SIGTERM) }
    return status
}

func fixtureAudioUnitRender(_ unit: AudioUnit, _ flags: UnsafeMutablePointer<AudioUnitRenderActionFlags>, _ timestamp: UnsafePointer<AudioTimeStamp>, _ bus: UInt32, _ frames: UInt32, _ buffers: UnsafeMutablePointer<AudioBufferList>) -> OSStatus {
    precondition(bus == 1 && frames == 4)
    buffers.pointee.mBuffers.mData = UnsafeMutableRawPointer(fixtureSamples)
    buffers.pointee.mBuffers.mDataByteSize = frames * 4
    return fixtureCall("render")
}

func fixtureAudioOutputUnitStop(_ unit: AudioUnit) -> OSStatus { fixtureCall("stop") }
func fixtureAudioUnitUninitialize(_ unit: AudioUnit) -> OSStatus { fixtureCall("uninitialize") }
func fixtureAudioComponentInstanceDispose(_ unit: AudioUnit) -> OSStatus { fixtureCall("dispose") }
