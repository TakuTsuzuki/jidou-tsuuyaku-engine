import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Execute production Swift ingress/ring/bootstrap with synthetic stdin. Property
// access throws and AVAudioEngine is never started: no HAL device is opened.
describe.skipIf(process.platform !== 'darwin')('S33-4b raw PCM recovery boundary', () => {
  let directory: string
  let binary: string
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'jido-native-raw-'))
    binary = join(directory, 'raw-test')
    const source = readFileSync(resolve('scripts/audio-play.swift'), 'utf8')
    const native = source.split('\nlet args = CommandLine.arguments\n')[0]
      .replace('private func getDeviceProperty(', 'private func unusedDeviceProperty(')
    const bootstrapStart = source.indexOf('    let descriptorIdentity: NinjaMicDescriptorIdentity?')
    const bootstrapEnd = source.indexOf('    emitLine([\n        "ok": true', bootstrapStart)
    const capacityStart = source.indexOf('    let state = StreamPlayerState(', source.indexOf('func runStreamMode('))
    const capacityEnd = source.indexOf('    let engine = AVAudioEngine()', capacityStart)
    expect(bootstrapStart >= 0 && bootstrapEnd > bootstrapStart).toBe(true)
    expect(capacityStart >= 0 && capacityEnd > capacityStart).toBe(true)
    writeFileSync(join(directory, 'main.swift'), native + `
private func getDeviceProperty(_ device: AudioDeviceID, selector: String, size: Int) throws -> Data {
    throw DeviceResolutionError("native-property-forbidden: " + selector)
}
private struct NoEngine { func stop() {} }
private func bootstrap(_ descriptorProtocol: Bool) {
    let engine = NoEngine()
    let device = ResolvedAudioDevice(id: 0, name: "NinjaMic 16ch", uid: "NinjaMic16ch_UID")
    let state = StreamPlayerState(capacity: 8192, channels: 1, preroll: 0, rePreroll: 0,
        rebufferAfter: 24000, declickRamp: 0, activityHangover: 24000)
    let zeroProbeObserved = AtomicInt64(1)
    let validatedFullToken = AtomicInt64()
    let fixedOpen: FixedDescriptor? = nil
    let helperGeneration: UInt64 = 1, routeSequence: UInt64 = 1, descriptorSequence: UInt64 = 1
${source.slice(bootstrapStart, bootstrapEnd)}
    _ = fixedFullToken
    print("ready \\(validatedFullToken.load()) receipt \\(descriptorIdentity != nil)")
}
private func productionCapacity() {
    let descriptorProtocol = false, renderRate = 24_000, renderChannels = 1
    let prerollMs = 0, rePrerollMs = 0, rebufferAfterMs = 250, declickMs = 0, activityHangoverMs = 150
    let renderFrames = { (ms: Int) -> Int in ms * renderRate / 1000 }
${source.slice(capacityStart, capacityEnd)}
    print(state.push([Float](repeating: 0.25, count: 9_600)))
}
private func ingress(_ invalidFd: Bool) {
    let state = StreamPlayerState(capacity: 8_192, channels: 1, preroll: 0, rePreroll: 0,
        rebufferAfter: 24_000, declickRamp: 0, activityHangover: 24_000)
    let producerDone = AtomicInt64()
    if CommandLine.arguments[1] == "stalled" {
        receiveRawPcm(state)
        print("unexpected drain")
        return
    }
    DispatchQueue.global(qos: .userInitiated).async {
        receiveRawPcm(state, inputFD: invalidFd ? -1 : STDIN_FILENO)
        producerDone.store(1)
    }
    // Fill the bounded ring before allowing the callback to consume any samples.
    usleep(50_000)
    let output = UnsafeMutablePointer<Float>.allocate(capacity: 256)
    defer { output.deallocate() }
    var captured: [Float] = []
    let deadline = Date().addingTimeInterval(3)
    while Date() < deadline {
        let before = state.snapshot().playedFrames
        var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: 1024, mData: output))
        withUnsafeMutablePointer(to: &list) {
            state.pull(into: UnsafeMutableAudioBufferListPointer($0), frameCount: 256)
        }
        let count = state.snapshot().playedFrames - before
        captured.append(contentsOf: UnsafeBufferPointer(start: output, count: count))
        if producerDone.load() != 0 && state.snapshot().drained { break }
        usleep(1_000)
    }
    let exact = captured.enumerated().allSatisfy { index, sample in
        sample == Float(Int16(index % 1_000)) / 32_768
    }
    print("frames \\(captured.count) exact \\(exact) done \\(producerDone.load()) drained \\(state.snapshot().drained)")
}
switch CommandLine.arguments[1] {
case "raw-bootstrap": bootstrap(false)
case "fixed-bootstrap": bootstrap(true)
case "capacity": productionCapacity()
case "read-error": ingress(true)
default: ingress(false)
}
`)
    execFileSync('swiftc', ['-O', '-module-cache-path', join(tmpdir(), 'jido-native-raw-cache'),
      join(directory, 'main.swift'), '-o', binary], { timeout: 60_000 })
  }, 70_000)
  afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  const run = (mode: string, input: Buffer = Buffer.alloc(0)) =>
    spawnSync(binary, [mode], { input, encoding: 'utf8', timeout: 7_000 })

  it('raw playback never reads nmws or claims an nmwr receipt; fixed remains gated', () => {
    const raw = run('raw-bootstrap')
    expect(raw.status, raw.stderr).toBe(0)
    expect(raw.stdout.trim()).toBe('ready 1 receipt false')
    const fixed = run('fixed-bootstrap')
    expect(fixed.status).toBe(1)
    expect(fixed.stderr).toContain('native-property-forbidden: nmws')
  })
  it('raw capacity admits the existing 400 ms self-test tone', () => {
    const result = run('capacity')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('true')
  })
  it('a burst beyond ring capacity waits for consumption and retains every sample in order', () => {
    const pcm = Buffer.alloc(24_000)
    for (let i = 0; i < 12_000; i++) pcm.writeInt16LE(i % 1_000, i * 2)
    const result = run('burst', pcm)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('frames 12000 exact true done 1 drained true')
    expect(result.stderr).not.toContain('"ok":false')
  })
  it('a permanent read error and incomplete PCM sample never become successful drain', () => {
    const readError = run('read-error')
    expect(readError.status).toBe(1)
    expect(readError.stdout).not.toContain('drained true')
    const odd = run('odd', Buffer.from([0, 0, 1]))
    expect(odd.status).toBe(1)
    expect(odd.stderr).toContain('odd PCM16 payload byte count')
  })
  it('a stalled callback bounds the producer wait and fails without drain', () => {
    const result = run('stalled', Buffer.alloc(24_000))
    expect(result.status, result.error?.message).toBe(1)
    expect(result.stderr).toContain('raw PCM backpressure:')
    expect(result.stdout).not.toContain('drain')
  }, 8_000)
})
