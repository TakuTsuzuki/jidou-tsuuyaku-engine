import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * S17-1 / CORE-2: `scripts/audio-feed.swift` converts the device native rate to the
 * requested output rate with a linear `StreamingResampler` that keeps
 * `sourcePosition` + `carry` across chunks. A defect in the carry produces clicks at
 * chunk boundaries or pitch drift while every E2E still passes (HANDOVER §1).
 *
 * This test compiles the production class itself (extracted verbatim from
 * audio-feed.swift, so a rewrite of the resampler is exercised, not a port) into a
 * tiny stdin/stdout harness and compares chunked processing against a single-shot
 * resample of the same tone:
 *   - sample-exact agreement (max |chunked - single| below a float32 epsilon)
 *   - no first-difference spike at any chunk boundary
 *   - total output length = N * out / in within the algorithm's ±1 edge sample
 * `npm test` must pass on a bare checkout (AP-18): the suite skips when no Swift
 * toolchain is present, and says so.
 */

const SOURCE = join(process.cwd(), 'scripts/audio-feed.swift')

function swiftcPath(): string | null {
  const probe = spawnSync('xcrun', ['-f', 'swiftc'], {
    encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL'
  })
  return probe.status === 0 ? probe.stdout.trim() : null
}

/** The production class, verbatim, minus the file-private access modifier. */
export function extractStreamingResampler(source: string): string {
  const start = source.indexOf('private final class StreamingResampler')
  expect(start, 'StreamingResampler class not found in audio-feed.swift').toBeGreaterThan(-1)
  const end = source.indexOf('\n}\n', start)
  return source.slice(start, end + 3).replace('private final class', 'final class')
}

const HARNESS_MAIN = `
let args = CommandLine.arguments
let inputRate = UInt32(args[1])!
let outputRate = UInt32(args[2])!
let plan = args[3]
let data = FileHandle.standardInput.readDataToEndOfFile()
let input: [Float] = data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
let resampler = StreamingResampler(inputRate: inputRate, outputRate: outputRate)
var output: [Float] = []
if plan == "all" {
  output = resampler.process(input)
} else {
  let sizes = plan.split(separator: ",").map { Int($0)! }
  var offset = 0
  var index = 0
  while offset < input.count {
    let count = min(sizes[index % sizes.count], input.count - offset)
    output.append(contentsOf: resampler.process(Array(input[offset..<(offset + count)])))
    offset += count
    index += 1
  }
}
output.withUnsafeBufferPointer { FileHandle.standardOutput.write(Data(buffer: $0)) }
`

function tone(sampleRate: number, seconds: number, hz = 440, amplitude = 0.8): Float32Array {
  const samples = new Float32Array(Math.round(sampleRate * seconds))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = amplitude * Math.sin((2 * Math.PI * hz * index) / sampleRate)
  }
  return samples
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let max = 0
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    max = Math.max(max, Math.abs(a[index] - b[index]))
  }
  return max
}

function maxFirstDifference(a: Float32Array): number {
  let max = 0
  for (let index = 1; index < a.length; index += 1) max = Math.max(max, Math.abs(a[index] - a[index - 1]))
  return max
}

const swiftc = swiftcPath()

describe.skipIf(swiftc === null)('S17-1 StreamingResampler carry across chunk boundaries (audio-feed.swift)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'streaming-resampler-'))
  const harness = join(dir, 'harness')

  beforeAll(() => {
    const classSource = extractStreamingResampler(readFileSync(SOURCE, 'utf8'))
    expect(classSource).toContain('private var sourcePosition')
    expect(classSource).toContain('private var carry: [Float]')
    writeFileSync(join(dir, 'main.swift'), `import Foundation\n${classSource}\n${HARNESS_MAIN}`)
    // Through xcrun (like the product's helper rebuilds) so SDKROOT/DEVELOPER_DIR resolve.
    const compile = spawnSync('xcrun', ['swiftc', '-O', join(dir, 'main.swift'), '-o', harness], {
      encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL'
    })
    expect(compile.status, compile.error?.message ?? compile.stderr).toBe(0)
  }, 180_000)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function run(input: Float32Array, inputRate: number, outputRate: number, plan: string): Float32Array {
    // Foundation readDataToEndOfFile hung on spawnSync's socket stdin in a full run.
    // A regular file has a fixed EOF; reopen it for every single/chunked comparison.
    const inputPath = join(dir, 'input.f32')
    writeFileSync(inputPath, Buffer.from(input.buffer, input.byteOffset, input.byteLength))
    const inputFd = openSync(inputPath, 'r')
    try {
      const result = spawnSync(harness, [String(inputRate), String(outputRate), plan], {
        stdio: [inputFd, 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
        timeout: 10_000,
        killSignal: 'SIGKILL'
      })
      expect(result.status, result.error?.message ?? result.stderr?.toString()).toBe(0)
      const bytes = new Uint8Array(result.stdout)
      return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    } finally {
      closeSync(inputFd)
    }
  }

  // Device native rates audio-feed sees (S17-1) -> the 24k Realtime / 48k mic-feed outputs (S64).
  const cases: Array<[inputRate: number, outputRate: number]> = [
    [48_000, 24_000],
    [44_100, 24_000],
    [96_000, 24_000],
    [44_100, 48_000]
  ]
  // Irregular chunking (the task's plan) and a degenerate plan that hits the `count < 2` carry guard.
  const plans = ['480,333,1024,7,2000', '1,2,3,5,480']
  const SECONDS = 2
  const EPSILON = 1e-5 // float32 ulp at |x|<=0.8 is ~6e-8; leaves room for one differently-rounded fraction

  for (const [inputRate, outputRate] of cases) {
    for (const plan of plans) {
      it(`${inputRate}->${outputRate} chunked [${plan}] equals single-shot`, () => {
        const input = tone(inputRate, SECONDS)
        const single = run(input, inputRate, outputRate, 'all')
        const chunked = run(input, inputRate, outputRate, plan)

        const expectedLength = (input.length * outputRate) / inputRate
        // The loop emits while sourcePosition + 1 < count: the last sample is edge-dependent.
        expect(Math.abs(single.length - expectedLength)).toBeLessThanOrEqual(2)
        expect(Math.abs(chunked.length - single.length)).toBeLessThanOrEqual(1)

        const diff = maxAbsDiff(single, chunked)
        expect(diff).toBeLessThan(EPSILON)

        // A dropped/duplicated sample at a boundary shows up as a step larger than the
        // tone's own maximum slope; the linear interpolator cannot exceed the input slope.
        const inputStep = 2 * 0.8 * Math.sin((Math.PI * 440) / outputRate)
        const singleStep = maxFirstDifference(single)
        const chunkedStep = maxFirstDifference(chunked)
        expect(singleStep).toBeLessThanOrEqual(inputStep * 1.001)
        expect(chunkedStep).toBeLessThanOrEqual(singleStep * 1.001 + EPSILON)
        console.log(
          `[S17-1] ${inputRate}->${outputRate} plan=[${plan}] len=${chunked.length}/${single.length} ` +
          `(expected ${expectedLength}) maxAbsDiff=${diff.toExponential(2)} ` +
          `maxStep chunked=${chunkedStep.toFixed(5)} single=${singleStep.toFixed(5)} bound=${inputStep.toFixed(5)}`
        )
      })
    }
  }

  it('identity rate passes chunks through untouched', () => {
    const input = tone(24_000, 0.5)
    expect(run(input, 24_000, 24_000, '7,480')).toEqual(input)
  })
})

describe.runIf(swiftc === null)('S17-1 StreamingResampler (no Swift toolchain)', () => {
  it.skip('skipped: xcrun swiftc not available on this machine', () => undefined)
})
