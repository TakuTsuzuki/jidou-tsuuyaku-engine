import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const swift = spawnSync('xcrun', ['-f', 'swiftc'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' })
const source = readFileSync(join(process.cwd(), 'scripts/audio-play.swift'), 'utf8')

// Real AVAudioFormat/PCMBuffer only: no engine, node, device, HAL property or capture.
// Extract the production rate/channel selection and format block verbatim, so a
// return to the channels-only initializer or a mono fallback fails this boundary.
describe.skipIf(swift.status !== 0)('S33-4b fixed NinjaMic 48k/16ch source format', () => {
  let dir: string
  let binary: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'audio-play-format-'))
    binary = join(dir, 'format')
    const dimensionsStart = source.indexOf('    let renderRate = descriptorProtocol ?')
    const dimensionsEnd = source.indexOf('    let state = StreamPlayerState(', dimensionsStart)
    const binding = 'else { fail("failed to bind output device") }'
    const bindingStart = source.indexOf(binding, dimensionsEnd)
    const formatEnd = source.indexOf('    let validatedFullToken = AtomicInt64()', bindingStart)
    expect(dimensionsStart).toBeGreaterThan(0)
    expect(dimensionsEnd).toBeGreaterThan(dimensionsStart)
    expect(bindingStart).toBeGreaterThan(dimensionsEnd)
    expect(formatEnd).toBeGreaterThan(bindingStart)
    const dimensions = source.slice(dimensionsStart, dimensionsEnd)
    const formatBlock = source.slice(bindingStart + binding.length, formatEnd)
    expect(formatBlock).not.toMatch(/AVAudioEngine|AudioObject|AudioUnit|AVAudioSourceNode/)
    writeFileSync(join(dir, 'main.swift'), `
import AVFoundation
import CoreAudio
import Foundation
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(message.utf8)); exit(1)
}
let descriptorProtocol = CommandLine.arguments[1] == "fixed"
let inputRate = Int(CommandLine.arguments[2])!
${dimensions}
${formatBlock}
guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4),
      let channelData = buffer.floatChannelData else { fail("no planar float storage") }
buffer.frameLength = 4
for channel in 0..<Int(format.channelCount) {
    for frame in 0..<4 { channelData[channel][frame] = Float(channel + 1) / 32 }
}
let buffers = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
let channelValues = (0..<Int(format.channelCount)).map { channelData[$0][0] }
let stream = format.streamDescription.pointee
let event: [String: Any] = [
    "sampleRate": format.sampleRate, "channels": format.channelCount,
    "interleaved": format.isInterleaved, "float32": format.commonFormat == .pcmFormatFloat32,
    "layoutTag": format.channelLayout?.layoutTag ?? 0,
    "bytesPerFrame": stream.mBytesPerFrame, "bitsPerChannel": stream.mBitsPerChannel,
    "bufferCount": buffers.count, "bufferChannels": buffers.map { $0.mNumberChannels },
    "channelValues": channelValues
]
print(String(data: try! JSONSerialization.data(withJSONObject: event), encoding: .utf8)!)
`)
    const result = spawnSync('xcrun', ['swiftc', join(dir, 'main.swift'), '-o', binary], {
      encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL'
    })
    expect(result.status, result.error?.message ?? result.stderr).toBe(0)
  }, 180_000)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function run(mode: 'fixed' | 'legacy', inputRate: number) {
    const result = spawnSync(binary, [mode, String(inputRate)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL'
    })
    expect(result.status, result.error?.message ?? result.stderr).toBe(0)
    return JSON.parse(result.stdout)
  }

  it.each([16_000, 24_000, 48_000])('source %i Hz retains the fixed 48k/16ch route and channel order', rate => {
    const result = run('fixed', rate)
    expect(result).toMatchObject({
      sampleRate: 48_000, channels: 16, interleaved: false, float32: true,
      layoutTag: (147 << 16) | 16, bytesPerFrame: 4, bitsPerChannel: 32,
      bufferCount: 16, bufferChannels: Array(16).fill(1),
      channelValues: Array.from({ length: 16 }, (_, index) => (index + 1) / 32)
    })
  })

  it.each([16_000, 24_000, 48_000])('legacy PCM source keeps mono at %i Hz', rate => {
    expect(run('legacy', rate)).toMatchObject({
      sampleRate: rate, channels: 1, interleaved: false, float32: true,
      bufferCount: 1, bufferChannels: [1], channelValues: [1 / 32]
    })
  })
})

it('keeps the selected format on source and mixer connection, with the physical route contract unchanged', () => {
  expect(source).toContain('AVAudioSourceNode(format: format)')
  expect(source).toContain('engine.connect(source, to: engine.mainMixerNode, format: format)')
  expect(source).toContain('format.mSampleRate == 48_000')
  expect(source).toContain('format.mChannelsPerFrame == 16')
  expect(source).toContain('format.mBytesPerFrame == 64')
  expect(source).toContain('format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0')
})
