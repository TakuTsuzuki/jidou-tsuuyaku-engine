// Replaces every CoreAudio call in the production monitor. Never opens a device.
import AudioToolbox
import CoreAudio
import Foundation

let fixtureFailure = ProcessInfo.processInfo.environment["MONITOR_FIXTURE_FAIL"] ?? ""
let fixtureMode = ProcessInfo.processInfo.environment["MONITOR_FIXTURE_MODE"] ?? "tone"
let fixtureQueue = DispatchQueue(label: "audio-monitor-fixture")
var fixtureCallback: AURenderCallbackStruct?
var fixtureTimer: DispatchSourceTimer?
let fixtureSamples = UnsafeMutablePointer<Float>.allocate(capacity: 4)
fixtureSamples.initialize(repeating: fixtureMode == "silence" ? 0 : 0.25, count: 4)

func fixtureCall(_ operation: String) -> OSStatus {
    let data = try! JSONSerialization.data(withJSONObject: ["fixtureCall": operation])
    FileHandle.standardError.write(data + Data([10]))
    return fixtureFailure.split(separator: ",").contains(Substring(operation)) ? -666 : noErr
}

func fixtureAudioObjectGetPropertyDataSize(_ id: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>, _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>) -> OSStatus {
    size.pointee = 4
    return fixtureCall("list-size")
}

func fixtureAudioObjectGetPropertyData(_ id: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>, _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>, _ data: UnsafeMutableRawPointer) -> OSStatus {
    switch address.pointee.mSelector {
    case kAudioHardwarePropertyDevices:
        data.assumingMemoryBound(to: AudioDeviceID.self).pointee = 1
        return fixtureCall("list-devices")
    case kAudioObjectPropertyName:
        data.assumingMemoryBound(to: CFString?.self).pointee = "Synthetic \"Mic\"" as CFString
        return fixtureCall("device-name")
    case kAudioDevicePropertyNominalSampleRate:
        data.assumingMemoryBound(to: Float64.self).pointee = fixtureMode == "invalid-rate" ? 0 : 48000
        return fixtureCall("sample-rate")
    default: fatalError("Unstubbed device property")
    }
}

func fixtureAudioComponentFindNext(_ component: AudioComponent?, _ desc: UnsafePointer<AudioComponentDescription>) -> AudioComponent? {
    return fixtureCall("find-component") == noErr ? OpaquePointer(bitPattern: 1) : nil
}

func fixtureAudioComponentInstanceNew(_ component: AudioComponent, _ instance: UnsafeMutablePointer<AudioUnit?>) -> OSStatus {
    let status = fixtureCall("create-unit")
    if status == noErr, fixtureMode != "missing-unit" { instance.pointee = AudioUnit(bitPattern: 2) }
    return status
}

func fixtureAudioUnitSetProperty(_ unit: AudioUnit, _ property: AudioUnitPropertyID, _ scope: AudioUnitScope, _ element: AudioUnitElement, _ data: UnsafeRawPointer, _ size: UInt32) -> OSStatus {
    let operation: String
    switch property {
    case kAudioOutputUnitProperty_EnableIO: operation = scope == kAudioUnitScope_Input ? "enable-input" : "disable-output"
    case kAudioOutputUnitProperty_CurrentDevice: operation = "set-device"
    case kAudioUnitProperty_StreamFormat: operation = "set-format"
    case kAudioOutputUnitProperty_SetInputCallback:
        operation = "set-callback"
        fixtureCallback = data.assumingMemoryBound(to: AURenderCallbackStruct.self).pointee
    default: fatalError("Unstubbed unit property")
    }
    return fixtureCall(operation)
}

func fixtureAudioUnitInitialize(_ unit: AudioUnit) -> OSStatus { fixtureCall("initialize") }

func fixtureAudioOutputUnitStart(_ unit: AudioUnit) -> OSStatus {
    // Only this owned child receives the signal; it also bounds the old broken helper.
    fixtureQueue.asyncAfter(deadline: .now() + .milliseconds(100)) { kill(getpid(), fixtureMode == "interrupt" ? SIGINT : SIGTERM) }
    let status = fixtureCall("start")
    guard status == noErr, fixtureMode != "no-callback" else { return status }
    let timer = DispatchSource.makeTimerSource(queue: fixtureQueue)
    timer.schedule(deadline: .now() + .milliseconds(2), repeating: .milliseconds(2))
    timer.setEventHandler {
        guard let callback = fixtureCallback else { return }
        var flags: AudioUnitRenderActionFlags = []
        var timestamp = AudioTimeStamp()
        _ = callback.inputProc!(callback.inputProcRefCon!, &flags, &timestamp, 1, fixtureMode == "no-samples" ? 0 : 4, nil)
    }
    fixtureTimer = timer
    timer.resume()
    return status
}

func fixtureAudioUnitRender(_ unit: AudioUnit, _ flags: UnsafeMutablePointer<AudioUnitRenderActionFlags>, _ timestamp: UnsafePointer<AudioTimeStamp>, _ bus: UInt32, _ frames: UInt32, _ buffers: UnsafeMutablePointer<AudioBufferList>) -> OSStatus {
    buffers.pointee.mBuffers.mData = fixtureMode == "missing-buffer" ? nil : UnsafeMutableRawPointer(fixtureSamples)
    buffers.pointee.mBuffers.mDataByteSize = fixtureMode == "short-buffer" ? 1 : frames * 4
    let status = fixtureCall("render")
    return fixtureMode == "render-on-stop" && fixtureTimer == nil ? -666 : status
}

func fixtureAudioOutputUnitStop(_ unit: AudioUnit) -> OSStatus {
    fixtureTimer?.cancel()
    fixtureQueue.sync {} // Match HAL's callback lifetime boundary before disposal.
    fixtureTimer = nil
    if fixtureMode == "render-on-stop", let callback = fixtureCallback {
        var flags: AudioUnitRenderActionFlags = []
        var timestamp = AudioTimeStamp()
        _ = callback.inputProc!(callback.inputProcRefCon!, &flags, &timestamp, 1, 4, nil)
    }
    return fixtureCall("stop")
}
func fixtureAudioUnitUninitialize(_ unit: AudioUnit) -> OSStatus { fixtureCall("uninitialize") }
func fixtureAudioComponentInstanceDispose(_ unit: AudioUnit) -> OSStatus { fixtureCall("dispose") }
